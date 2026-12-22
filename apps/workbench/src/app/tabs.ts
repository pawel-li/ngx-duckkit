import { computed, signal } from '@angular/core';

export interface QueryTab {
  readonly id: number;
  readonly name: string;
  readonly text: string;
}

const FIRST: QueryTab = {
  id: 1,
  name: 'Query 1',
  text: `-- Ctrl+Enter or Cmd+Enter runs the query, or only what you select.
SELECT name, sum(quantity) AS sold, sum(quantity * price) AS revenue
FROM sales
JOIN ducks ON ducks.id = duck_id
GROUP BY ALL
ORDER BY revenue DESC;
`,
};

/** The queries that are open, and which one is on show. */
export class QueryTabs {
  readonly #all = signal<readonly QueryTab[]>([FIRST]);
  readonly #currentId = signal(FIRST.id);

  readonly all = this.#all.asReadonly();
  readonly current = computed(
    () =>
      this.#all().find(({ id }) => id === this.#currentId()) ?? this.#all()[0],
  );

  select(id: number): void {
    this.#currentId.set(id);
  }

  setText(text: string): void {
    const { id } = this.current();
    this.#all.update((all) =>
      all.map((tab) => (tab.id === id ? { ...tab, text } : tab)),
    );
  }

  open(text = ''): void {
    const id = Math.max(...this.#all().map((tab) => tab.id)) + 1;
    this.#all.update((all) => [...all, { id, name: `Query ${id}`, text }]);
    this.#currentId.set(id);
  }

  /** The last tab stays. */
  close(id: number): void {
    const all = this.#all();
    if (all.length === 1) return;
    const index = all.findIndex((tab) => tab.id === id);
    if (id === this.#currentId()) {
      this.#currentId.set((all[index + 1] ?? all[index - 1]).id);
    }
    this.#all.set(all.filter((tab) => tab.id !== id));
  }
}
