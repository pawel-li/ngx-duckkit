/** The signals that can stop a task; those not given are skipped. */
export type AbortSignals = readonly (AbortSignal | undefined)[];
