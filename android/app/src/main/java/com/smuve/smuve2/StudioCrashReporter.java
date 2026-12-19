package com.smuve.smuve2;

import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Debug;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Native Android crash and ANR reporting for the release build.
 *
 * The WebView crash client covers JavaScript failures. This class covers the
 * process itself: uncaught Java/Kotlin exceptions and main-thread ANRs.
 * Reports use the Sentry envelope protocol directly over HttpURLConnection, so
 * no SDK dependency is added to the APK.
 *
 * Configure the DSN at build time with the Gradle property or environment
 * variable SMUVE_SENTRY_DSN. Without it the reporter installs nothing and
 * spends no work. Failed sends are committed synchronously to a small
 * SharedPreferences queue and retried on the next app start. ANRs are reported
 * while the app is visible or while one of its foreground services (playback,
 * capture, screen share) is keeping the process alive.
 */
public final class StudioCrashReporter {
    private static final String TAG = "StudioCrashReporter";
    private static final String PREFS_NAME = "studio_crash_reports";
    private static final String QUEUE_KEY = "pending";
    private static final int MAX_QUEUED_REPORTS = 10;
    private static final long ANR_THRESHOLD_MS = 5000L;
    private static final long WATCHDOG_INTERVAL_MS = 2000L;
    private static final int HTTP_TIMEOUT_MS = 1500;

    private static boolean installed = false;
    private static Context appContext;
    private static Handler mainHandler;
    private static ScheduledExecutorService watchdog;
    private static volatile long lastMainThreadTick = 0L;
    private static volatile boolean anrReportedForStall = false;
    private static Thread.UncaughtExceptionHandler previousHandler;

    private StudioCrashReporter() {}

    /** Install once, before the Activity creates its WebView. */
    public static synchronized void install(Context context) {
        if (installed || context == null) return;
        installed = true;
        appContext = context.getApplicationContext();
        if (appContext == null) appContext = context;

        previousHandler = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override
            public void uncaughtException(Thread thread, Throwable throwable) {
                try {
                    reportCrash(thread, throwable);
                } catch (Throwable ignored) {
                    // The original failure must still reach the platform handler.
                }
                if (previousHandler != null) {
                    previousHandler.uncaughtException(thread, throwable);
                } else {
                    android.os.Process.killProcess(android.os.Process.myPid());
                    System.exit(10);
                }
            }
        });

        if (resolveDsn().isEmpty()) {
            Log.i(TAG, "Native crash reporting is off: SMUVE_SENTRY_DSN is not set.");
            return;
        }

        startWatchdog();
        if (!watchdog.isShutdown()) {
            watchdog.execute(new Runnable() {
                @Override
                public void run() {
                    flushQueuedReports();
                }
            });
        }
    }

    private static void startWatchdog() {
        mainHandler = new Handler(Looper.getMainLooper());
        lastMainThreadTick = SystemClock.uptimeMillis();
        anrReportedForStall = false;

        Runnable heartbeat = new Runnable() {
            @Override
            public void run() {
                lastMainThreadTick = SystemClock.uptimeMillis();
                anrReportedForStall = false;
                mainHandler.postDelayed(this, 1000L);
            }
        };
        mainHandler.post(heartbeat);

        if (watchdog != null) return;
        watchdog = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "smuve-anr-watchdog");
            thread.setDaemon(true);
            return thread;
        });
        watchdog.scheduleAtFixedRate(new Runnable() {
            @Override
            public void run() {
                checkForAnr();
            }
        }, ANR_THRESHOLD_MS, WATCHDOG_INTERVAL_MS, TimeUnit.MILLISECONDS);
    }

    private static void checkForAnr() {
        try {
            if (appContext == null || Debug.isDebuggerConnected()) return;
            long now = SystemClock.uptimeMillis();
            if (!isAppVisible() && !hasForegroundService()) {
                // A frozen background app is not an ANR. A foreground service
                // (playback, capture, screen share) must stay responsive even
                // when the Activity is hidden.
                lastMainThreadTick = now;
                return;
            }
            if (anrReportedForStall) return;
            long stalledMs = now - lastMainThreadTick;
            if (stalledMs < ANR_THRESHOLD_MS) return;

            anrReportedForStall = true;
            Thread mainThread = Looper.getMainLooper().getThread();
            StackTraceElement[] stack = mainThread != null
                ? mainThread.getStackTrace()
                : new StackTraceElement[0];
            reportEvent(
                "native-anr",
                null,
                mainThread != null ? mainThread.getName() : "main",
                stack,
                stalledMs
            );
        } catch (Throwable error) {
            Log.w(TAG, "ANR watchdog check failed", error);
        }
    }

    private static boolean isAppVisible() {
        try {
            ActivityManager manager =
                (ActivityManager) appContext.getSystemService(Context.ACTIVITY_SERVICE);
            if (manager == null) return true;
            ActivityManager.RunningAppProcessInfo info =
                new ActivityManager.RunningAppProcessInfo();
            ActivityManager.getMyMemoryState(info);
            return info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE;
        } catch (Throwable ignored) {
            return true;
        }
    }

    /**
     * Android reports our own foreground services through getRunningServices().
     * A playback or microphone service keeps the process alive behind a lock
     * screen; an ANR there is real and must be reported even when no Activity
     * is visible. Only this app's services are considered.
     */
    @SuppressWarnings("deprecation")
    private static boolean hasForegroundService() {
        try {
            ActivityManager manager =
                (ActivityManager) appContext.getSystemService(Context.ACTIVITY_SERVICE);
            if (manager == null) return false;
            ActivityManager.RunningAppProcessInfo info =
                new ActivityManager.RunningAppProcessInfo();
            ActivityManager.getMyMemoryState(info);
            if (info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE) {
                return true;
            }
            List<ActivityManager.RunningServiceInfo> services =
                manager.getRunningServices(Integer.MAX_VALUE);
            if (services == null) return false;
            int myPid = android.os.Process.myPid();
            int myUid = android.os.Process.myUid();
            for (ActivityManager.RunningServiceInfo service : services) {
                if (service == null || !service.foreground) continue;
                if (service.pid == myPid || service.uid == myUid) return true;
            }
            return false;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static void reportCrash(Thread thread, Throwable throwable) {
        if (appContext == null || resolveDsn().isEmpty()) return;
        StackTraceElement[] stack = throwable != null
            ? throwable.getStackTrace()
            : new StackTraceElement[0];
        reportEvent(
            "native-crash",
            throwable,
            thread != null ? thread.getName() : "unknown",
            stack,
            0L
        );
    }

    private static void reportEvent(
        String source,
        Throwable throwable,
        String threadName,
        StackTraceElement[] stack,
        long stalledMs
    ) {
        try {
            String dsn = resolveDsn();
            ParsedDsn parsed = parseDsn(dsn);
            if (parsed == null) return;

            String eventId = UUID.randomUUID().toString().replace("-", "");
            JSONObject event = new JSONObject();
            event.put("event_id", eventId);
            event.put("timestamp", System.currentTimeMillis() / 1000L);
            event.put("platform", "java");
            event.put("level", "error");
            event.put("environment", resolveEnvironment());
            event.put("logger", "studio-native");
            event.put("release", resolveRelease());

            JSONObject tags = new JSONObject();
            tags.put("source", source);
            event.put("tags", tags);

            JSONObject exception = new JSONObject();
            exception.put("type", throwable != null
                ? throwable.getClass().getName()
                : "ANR");
            exception.put("value", throwable != null
                ? safeMessage(throwable)
                : "Main thread blocked for " + stalledMs + " ms");

            JSONObject stacktrace = new JSONObject();
            stacktrace.put("frames", buildFrames(stack));
            exception.put("stacktrace", stacktrace);

            JSONArray values = new JSONArray();
            values.put(exception);
            JSONObject exceptionBlock = new JSONObject();
            exceptionBlock.put("values", values);
            event.put("exception", exceptionBlock);

            JSONObject extra = new JSONObject();
            extra.put("thread", threadName != null ? threadName : "unknown");
            extra.put("app_version", resolveVersionName());
            extra.put("android_sdk", Build.VERSION.SDK_INT);
            extra.put("device", Build.MANUFACTURER + " " + Build.MODEL);
            if (stalledMs > 0L) extra.put("stalled_ms", stalledMs);
            event.put("extra", extra);

            String envelope = new JSONObject().put("event_id", eventId).toString()
                + "\n"
                + new JSONObject().put("type", "event").toString()
                + "\n"
                + event.toString()
                + "\n";

            if (!sendEnvelope(parsed, envelope)) {
                queueEnvelope(envelope);
            }
        } catch (Throwable error) {
            Log.w(TAG, "Could not build native crash report", error);
        }
    }

    private static String safeMessage(Throwable throwable) {
        String message = throwable.getMessage();
        if (message == null || message.isEmpty()) return throwable.getClass().getSimpleName();
        return message.length() > 1000 ? message.substring(0, 1000) : message;
    }

    private static JSONArray buildFrames(StackTraceElement[] stack) {
        JSONArray frames = new JSONArray();
        if (stack == null) return frames;
        int limit = Math.min(stack.length, 120);
        for (int i = 0; i < limit; i++) {
            StackTraceElement element = stack[i];
            try {
                JSONObject frame = new JSONObject();
                frame.put("function", element.getMethodName());
                frame.put("module", element.getClassName());
                frame.put("filename", element.getFileName() != null
                    ? element.getFileName()
                    : element.getClassName());
                frame.put("lineno", Math.max(0, element.getLineNumber()));
                frame.put("in_app", true);
                frames.put(frame);
            } catch (Throwable ignored) {
                // Skip one malformed frame rather than losing the whole report.
            }
        }
        return frames;
    }

    private static boolean sendEnvelope(ParsedDsn parsed, String envelope) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(parsed.endpoint);
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(HTTP_TIMEOUT_MS);
            connection.setReadTimeout(HTTP_TIMEOUT_MS);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/x-sentry-envelope");
            connection.setRequestProperty(
                "X-Sentry-Auth",
                "Sentry sentry_version=7, sentry_key=" + parsed.publicKey
                    + ", sentry_client=smuve-android/1.0"
            );
            byte[] body = envelope.getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(body.length);
            OutputStream output = connection.getOutputStream();
            try {
                output.write(body);
                output.flush();
            } finally {
                output.close();
            }
            int status = connection.getResponseCode();
            InputStream input = status >= 400
                ? connection.getErrorStream()
                : connection.getInputStream();
            if (input != null) {
                try {
                    byte[] scratch = new byte[1024];
                    while (input.read(scratch) != -1) {
                        // Drain so the connection can be reused and closed cleanly.
                    }
                } finally {
                    input.close();
                }
            }
            return status >= 200 && status < 300;
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static void queueEnvelope(String envelope) {
        if (appContext == null) return;
        synchronized (StudioCrashReporter.class) {
            try {
                SharedPreferences prefs =
                    appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                JSONArray queue = readQueue(prefs);
                while (queue.length() >= MAX_QUEUED_REPORTS) {
                    queue.remove(0);
                }
                queue.put(envelope);
                // commit() writes to disk before the crash process dies;
                // apply() is asynchronous and can be lost with the process.
                boolean saved = prefs.edit()
                    .putString(QUEUE_KEY, queue.toString())
                    .commit();
                if (!saved) {
                    Log.w(TAG, "Could not persist the queued crash report");
                }
            } catch (Throwable ignored) {
                // A full disk must not mask the original crash.
            }
        }
    }

    private static void flushQueuedReports() {
        if (appContext == null) return;
        ParsedDsn parsed = parseDsn(resolveDsn());
        if (parsed == null) return;
        try {
            SharedPreferences prefs =
                appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            JSONArray queue;
            synchronized (StudioCrashReporter.class) {
                queue = readQueue(prefs);
            }
            if (queue.length() == 0) return;

            // Send outside the lock so a crash on another thread can commit its
            // report immediately instead of waiting for queued HTTP timeouts.
            JSONArray delivered = new JSONArray();
            for (int i = 0; i < queue.length(); i++) {
                String envelope = queue.optString(i, "");
                if (!envelope.isEmpty() && sendEnvelope(parsed, envelope)) {
                    delivered.put(envelope);
                }
            }
            if (delivered.length() == 0) return;

            synchronized (StudioCrashReporter.class) {
                // Re-read: a crash that happened while we were sending may
                // have appended a new report, and it must not be overwritten.
                JSONArray current = readQueue(prefs);
                JSONArray remaining = new JSONArray();
                for (int i = 0; i < current.length(); i++) {
                    String envelope = current.optString(i, "");
                    boolean wasDelivered = false;
                    for (int j = 0; j < delivered.length(); j++) {
                        if (envelope.equals(delivered.optString(j, ""))) {
                            wasDelivered = true;
                            delivered.remove(j);
                            break;
                        }
                    }
                    if (!wasDelivered) remaining.put(envelope);
                }
                boolean saved = remaining.length() == 0
                    ? prefs.edit().remove(QUEUE_KEY).commit()
                    : prefs.edit()
                        .putString(QUEUE_KEY, remaining.toString())
                        .commit();
                if (!saved) {
                    Log.w(TAG, "Could not update the queued crash report store");
                }
            }
        } catch (Throwable error) {
            Log.w(TAG, "Could not flush queued crash reports", error);
        }
    }

    private static JSONArray readQueue(SharedPreferences prefs) {
        String raw = prefs.getString(QUEUE_KEY, null);
        if (raw == null || raw.isEmpty()) return new JSONArray();
        try {
            return new JSONArray(raw);
        } catch (Throwable ignored) {
            return new JSONArray();
        }
    }

    private static String resolveDsn() {
        return resourceString("sentry_dsn").trim();
    }

    private static String resolveEnvironment() {
        String configured = resourceString("sentry_environment").trim();
        if (!configured.isEmpty()) return configured;
        try {
            boolean debuggable = appContext != null
                && (appContext.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            return debuggable ? "development" : "production";
        } catch (Throwable ignored) {
            return "production";
        }
    }

    private static String resolveRelease() {
        return "smuve-android@" + resolveVersionName();
    }

    private static String resolveVersionName() {
        try {
            if (appContext == null) return "unknown";
            return appContext.getPackageManager()
                .getPackageInfo(appContext.getPackageName(), 0).versionName;
        } catch (Throwable ignored) {
            return "unknown";
        }
    }

    private static String resourceString(String name) {
        if (appContext == null) return "";
        try {
            int id = appContext.getResources().getIdentifier(
                name,
                "string",
                appContext.getPackageName()
            );
            if (id == 0) return "";
            String value = appContext.getString(id);
            return value != null ? value : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static ParsedDsn parseDsn(String dsn) {
        if (dsn == null || dsn.trim().isEmpty()) return null;
        try {
            Uri uri = Uri.parse(dsn.trim());
            String scheme = uri.getScheme();
            String host = uri.getHost();
            String userInfo = uri.getUserInfo();
            String path = uri.getPath();
            if (scheme == null || host == null || userInfo == null || path == null) {
                return null;
            }
            String publicKey = userInfo.split(":")[0];
            String[] segments = path.split("/");
            String projectId = "";
            for (int i = segments.length - 1; i >= 0; i--) {
                if (!segments[i].isEmpty()) {
                    projectId = segments[i];
                    break;
                }
            }
            if (publicKey.isEmpty() || projectId.isEmpty()) return null;
            return new ParsedDsn(
                scheme + "://" + host + "/api/" + projectId + "/envelope/",
                publicKey
            );
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static final class ParsedDsn {
        final String endpoint;
        final String publicKey;

        ParsedDsn(String endpoint, String publicKey) {
            this.endpoint = endpoint;
            this.publicKey = publicKey;
        }
    }
}
