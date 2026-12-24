import { Injectable } from '@angular/core';

export interface KnowledgeEntry {
  id: string;
  title: string;
  category: KnowledgeCategory;
  subcategory: string;
  content: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Advanced' | 'Expert';
  tags: string[];
  actionRequired?: string;
  relatedEntries?: string[];
  sources?: string[];
  jurisdiction?: string;
  reviewedAt?: string;
}

export type KnowledgeCategory =
  | 'Production'
  | 'Songwriting'
  | 'Vocal'
  | 'Marketing'
  | 'Business'
  | 'Legal'
  | 'Distribution'
  | 'Career';

@Injectable({ providedIn: 'root' })
export class SmuveKnowledgeEngine {
  private base: KnowledgeEntry[] | null = null;
  private loading: Promise<KnowledgeEntry[]> | null = null;
  private loadFailedState = false;

  /** True when the latest data-chunk load failed; callers can soften replies. */
  get loadFailed(): boolean {
    return this.loadFailedState;
  }

  /** Separate method so a failed chunk load can be tested without a network. */
  private loadKnowledgeModule(): Promise<{ KNOWLEDGE_BASE: KnowledgeEntry[] }> {
    return import('./smuve-knowledge-data');
  }

  /**
   * Load the curated entries once, on demand. The data lives in its own
   * dynamic-import chunk so opening the assistant does not carry the full
   * knowledge base until a knowledge path actually needs it. A failed chunk
   * load returns no entries instead of rejecting, and the next call retries.
   */
  async loadKnowledgeBase(): Promise<KnowledgeEntry[]> {
    if (this.base) return this.base;
    if (!this.loading) {
      this.loading = this.loadKnowledgeModule()
        .then((module) => {
          this.base = module.KNOWLEDGE_BASE;
          this.loadFailedState = false;
          return this.base;
        })
        .catch(() => {
          this.loadFailedState = true;
          this.loading = null;
          return [];
        });
    }
    return this.loading;
  }

  async getAllKnowledge(): Promise<KnowledgeEntry[]> {
    return this.loadKnowledgeBase();
  }

  async getByCategory(category: KnowledgeCategory): Promise<KnowledgeEntry[]> {
    const base = await this.loadKnowledgeBase();
    return base.filter((e) => e.category === category);
  }

  async getByTags(tags: string[]): Promise<KnowledgeEntry[]> {
    const base = await this.loadKnowledgeBase();
    return base.filter((e) =>
      tags.some((t) => e.tags.includes(t.toLowerCase()))
    );
  }

  async search(query: string): Promise<KnowledgeEntry[]> {
    const tokens = query.toLowerCase().match(/[a-z0-9]+/g)?.filter((t) => !['a', 'the', 'me', 'my', 'to', 'of', 'in', 'and', 'how', 'what', 'is', 'are', 'do', 'i', 'explain', 'teach', 'about', 'please'].includes(t)) || [];
    if (!tokens.length) return [];
    const base = await this.loadKnowledgeBase();
    return base.map((entry, index) => {
      const heading = `${entry.title} ${entry.tags.join(' ')} ${entry.category} ${entry.subcategory}`.toLowerCase();
      const body = entry.content.toLowerCase();
      const score = tokens.reduce((sum, token) => sum + (heading.includes(token) ? 5 : body.includes(token) ? 1 : 0), 0);
      const matches = tokens.filter((token) => heading.includes(token) || body.includes(token)).length;
      return { entry, index, score: matches >= Math.ceil(tokens.length / 2) ? score : 0 };
    }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.entry);
  }

  async getRandomByCategory(category: KnowledgeCategory): Promise<KnowledgeEntry | null> {
    const canonical = ['Production', 'Songwriting', 'Vocal', 'Marketing', 'Business', 'Legal', 'Distribution', 'Career'].find((c) => c.toLowerCase() === String(category).toLowerCase()) as KnowledgeCategory | undefined;
    const entries = canonical ? await this.getByCategory(canonical) : [];
    if (entries.length === 0) return null;
    return entries[Math.floor(Math.random() * entries.length)];
  }

  async getCounts(): Promise<Record<KnowledgeCategory, number>> {
    const base = await this.loadKnowledgeBase();
    const counts: any = {};
    for (const entry of base) {
      counts[entry.category] = (counts[entry.category] || 0) + 1;
    }
    return counts;
  }

  async generateLesson(
    domain: KnowledgeCategory
  ): Promise<{ title: string; steps: string[]; sourceEntry: KnowledgeEntry } | null> {
    const entry = await this.getRandomByCategory(domain);
    if (!entry) return null;

    const actionStep = entry.actionRequired
      ? `ACTION: ${entry.actionRequired}`
      : null;
    const steps = [
      `STUDY: ${entry.title}`,
      `DIFFICULTY: ${entry.difficulty}`,
      `READ: ${entry.content.substring(0, 200)}...`,
      ...(actionStep ? [actionStep] : []),
      `APPLY: Adapt this to your declared goals, resources and territory.`,
      `REVIEW: Verify evidence and compare against your intended outcome.`,
    ];

    return {
      title: `S.M.U.V.E LESSON: ${entry.title}`,
      steps,
      sourceEntry: entry,
    };
  }
}
