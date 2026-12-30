import type * as aq from 'arquero';

export type DataframeDtype = 'number' | 'string' | 'boolean' | 'date' | 'object' | 'null' | 'mixed';

export interface DataframeRef {
    __dfRef: 1;
    id: string;
    epoch: string;
    ownerPackageId: string;
    numRows: number;
    numCols: number;
    columns: string[];
    dtypes: Record<string, DataframeDtype>;
    approxBytes: number;
    sampleRows?: Record<string, unknown>[];
}

export const DATAFRAMES_PACKAGE_ID = 'com.gravitydock.dataframes';

export class StaleDataframeError extends Error {
    constructor() {
        super('Dataframe data is no longer available. Re-run the node that produced it.');
        this.name = 'StaleDataframeError';
    }
}

export function isDataframeRef(val: unknown): val is DataframeRef {
    return Boolean(val && typeof val === 'object' && (val as DataframeRef).__dfRef === 1 && typeof (val as DataframeRef).id === 'string');
}

interface Entry {
    table: aq.internal.Table;
    bytes: number;
    ref: DataframeRef;
}

const MB = 1048576;
const SAMPLE_ROW_LIMIT = 50;
const DTYPE_SAMPLE_LIMIT = 50;
const MAX_SAMPLE_STRING_LEN = 200;

function inferColumnDtype(table: aq.internal.Table, col: string, numRows: number): DataframeDtype {
    const limit = Math.min(numRows, DTYPE_SAMPLE_LIMIT);
    let detected: DataframeDtype | null = null;
    for (let i = 0; i < limit; i++) {
        const val = table.get(col, i);
        if (val === null || val === undefined) continue;
        let current: DataframeDtype;
        if (typeof val === 'number') current = 'number';
        else if (typeof val === 'boolean') current = 'boolean';
        else if (typeof val === 'string') current = 'string';
        else if (val instanceof Date) current = 'date';
        else current = 'object';

        if (detected === null) {
            detected = current;
        } else if (detected !== current) {
            return 'mixed';
        }
    }
    return detected ?? 'null';
}

function estimateBytes(table: aq.internal.Table, columns: string[], numRows: number): number {
    if (numRows === 0 || columns.length === 0) return 0;
    const sampleRows = Math.min(numRows, 25);
    let sampleBytes = 0;
    for (const col of columns) {
        for (let i = 0; i < sampleRows; i++) {
            const val = table.get(col, i);
            if (typeof val === 'string') sampleBytes += val.length * 2 + 16;
            else if (typeof val === 'number') sampleBytes += 8;
            else if (typeof val === 'boolean') sampleBytes += 4;
            else if (val instanceof Date) sampleBytes += 16;
            else if (val === null || val === undefined) sampleBytes += 4;
            else sampleBytes += 32;
        }
    }
    return Math.ceil((sampleBytes / sampleRows) * numRows);
}

function buildSampleRows(table: aq.internal.Table, columns: string[], numRows: number): Record<string, unknown>[] {
    const limit = Math.min(numRows, SAMPLE_ROW_LIMIT);
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < limit; i++) {
        const row: Record<string, unknown> = {};
        for (const col of columns) {
            const val = table.get(col, i);
            if (typeof val === 'string' && val.length > MAX_SAMPLE_STRING_LEN) {
                row[col] = val.slice(0, MAX_SAMPLE_STRING_LEN) + '…';
            } else if (val instanceof Date) {
                row[col] = val.toISOString();
            } else if (typeof val === 'bigint') {
                row[col] = val.toString();
            } else {
                row[col] = val;
            }
        }
        rows.push(row);
    }
    return rows;
}

class DataframeStore {
    readonly epoch = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    private entries = new Map<string, Entry>();
    private ids = new WeakMap<object, string>();
    private counter = 0;
    private usedBytes = 0;
    private budgetBytes = 1536 * MB;

    setBudgetMB(megabytes: number): void {
        if (!Number.isFinite(megabytes) || megabytes <= 0) return;
        this.budgetBytes = megabytes * MB;
        this.evict(undefined);
    }

    put(table: aq.internal.Table): DataframeRef {
        const existingId = this.ids.get(table as unknown as object);
        if (existingId) {
            const entry = this.entries.get(existingId);
            if (entry) {
                this.touch(existingId);
                return entry.ref;
            }
        }

        const id = `${this.epoch}:${++this.counter}`;
        const columns = table.columnNames();
        const numRows = table.numRows();
        const numCols = columns.length;
        const dtypes: Record<string, DataframeDtype> = {};
        for (const col of columns) {
            dtypes[col] = inferColumnDtype(table, col, numRows);
        }
        const bytes = estimateBytes(table, columns, numRows);
        const ref: DataframeRef = {
            __dfRef: 1,
            id,
            epoch: this.epoch,
            ownerPackageId: DATAFRAMES_PACKAGE_ID,
            numRows,
            numCols,
            columns,
            dtypes,
            approxBytes: bytes,
            sampleRows: buildSampleRows(table, columns, numRows),
        };

        this.entries.set(id, { table, bytes, ref });
        this.ids.set(table as unknown as object, id);
        this.usedBytes += bytes;
        this.evict(id);
        return ref;
    }

    get(ref: DataframeRef): aq.internal.Table {
        if (!ref || ref.epoch !== this.epoch) throw new StaleDataframeError();
        const entry = this.entries.get(ref.id);
        if (!entry) throw new StaleDataframeError();
        this.touch(ref.id);
        return entry.table;
    }

    release(ids: string[]): number {
        let released = 0;
        for (const id of ids) {
            const entry = this.entries.get(id);
            if (!entry) continue;
            this.entries.delete(id);
            this.usedBytes -= entry.bytes;
            released++;
        }
        return released;
    }

    stats(): { epoch: string; count: number; usedMB: number; budgetMB: number } {
        return {
            epoch: this.epoch,
            count: this.entries.size,
            usedMB: Number((this.usedBytes / MB).toFixed(2)),
            budgetMB: Math.round(this.budgetBytes / MB),
        };
    }

    private touch(id: string): void {
        const entry = this.entries.get(id);
        if (!entry) return;
        this.entries.delete(id);
        this.entries.set(id, entry);
    }

    private evict(protectedId: string | undefined): void {
        for (const [id, entry] of this.entries) {
            if (this.usedBytes <= this.budgetBytes) return;
            if (id === protectedId) continue;
            this.entries.delete(id);
            this.usedBytes -= entry.bytes;
        }
    }
}

export const dataframeStore = new DataframeStore();
