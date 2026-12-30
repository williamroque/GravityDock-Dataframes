import * as aq from 'arquero';
import { dataframeStore, isDataframeRef } from './store';

export function sanitizeTable(table: any): any {
    if (!table || typeof table.numRows !== 'function') return table;
    if (
        table.numCols() === 2 &&
        table.columnNames()[0] === 'key' &&
        table.columnNames()[1] === 'value' &&
        table.numRows() > 0 &&
        Array.isArray(table.get('value', 0))
    ) {
        try {
            const colMap: Record<string, any[]> = {};
            const colNames: string[] = [];
            const n = table.numRows();
            for (let i = 0; i < n; i++) {
                const k = String(table.get('key', i));
                const v = table.get('value', i);
                colMap[k] = Array.isArray(v) ? v : [v];
                colNames.push(k);
            }
            return aq.table(colMap, colNames);
        } catch {
            return table;
        }
    }
    return table;
}

export function extractTable(data: any): aq.internal.Table | null {
    if (!data) return null;
    let current = data;

    for (let i = 0; i < 5; i++) {
        if (!current || typeof current !== 'object') break;
        if (typeof current.numRows === 'function' && typeof current.objects === 'function') {
            return sanitizeTable(current as aq.internal.Table);
        }
        if (isDataframeRef(current)) {
            return sanitizeTable(dataframeStore.get(current));
        }
        if (current.__arqueroArrow instanceof Uint8Array) {
            try {
                return sanitizeTable(aq.fromArrow(current.__arqueroArrow));
            } catch {
                break;
            }
        }
        if (current.__arqueroCols && typeof current.__arqueroCols === 'object') {
            try {
                return sanitizeTable(aq.table(current.__arqueroCols, current.columns));
            } catch {
                break;
            }
        }
        if (current.__arqueroData) {
            try {
                const t = Array.isArray(current.__arqueroData)
                    ? aq.from(current.__arqueroData, current.columns)
                    : aq.table(current.__arqueroData, current.columns);
                return sanitizeTable(t);
            } catch {
                break;
            }
        }
        if (current._data && typeof current._data === 'object') {
            try {
                const t = aq.table(current._data, current._names);
                return sanitizeTable(t);
            } catch {
                break;
            }
        }
        if (current.type === 'core:dataframe' && current.content) {
            current = current.content;
            continue;
        }
        if (current.Data !== undefined) {
            current = current.Data;
            continue;
        }
        if (current.Dataframe !== undefined) {
            current = current.Dataframe;
            continue;
        }
        if (current.dataframe !== undefined) {
            current = current.dataframe;
            continue;
        }
        if (current.table !== undefined) {
            current = current.table;
            continue;
        }
        if (current.content !== undefined) {
            current = current.content;
            continue;
        }
        break;
    }

    if (!current) return null;
    let table: aq.internal.Table | null = null;
    if (typeof current.numRows === 'function' && typeof current.objects === 'function') {
        table = current as aq.internal.Table;
    } else if (isDataframeRef(current)) {
        table = dataframeStore.get(current);
    } else if (current.__arqueroArrow instanceof Uint8Array) {
        try {
            table = aq.fromArrow(current.__arqueroArrow);
        } catch {
            return null;
        }
    } else if (current.__arqueroCols && typeof current.__arqueroCols === 'object') {
        try {
            table = aq.table(current.__arqueroCols, current.columns);
        } catch {
            return null;
        }
    } else if (current.__arqueroData) {
        try {
            table = Array.isArray(current.__arqueroData)
                ? aq.from(current.__arqueroData, current.columns)
                : aq.table(current.__arqueroData, current.columns);
        } catch {
            return null;
        }
    } else if (current._data && typeof current._data === 'object') {
        try {
            table = aq.table(current._data, current._names);
        } catch {
            return null;
        }
    } else if (Array.isArray(current)) {
        try {
            table = aq.from(current);
        } catch {
            return null;
        }
    } else if (Array.isArray(current.rows)) {
        try {
            table = aq.from(current.rows, current.columns);
        } catch {
            return null;
        }
    } else if (current.columns && Array.isArray(current.columns)) {
        try {
            const emptyCols: Record<string, any[]> = {};
            for (const col of current.columns) {
                emptyCols[col] = [];
            }
            table = aq.table(emptyCols, current.columns);
        } catch {
            return null;
        }
    }

    return sanitizeTable(table);
}

export function buildTableFromRows(rows: Record<string, any>[], columnNames: string[]): aq.internal.Table {
    if (rows.length > 0) {
        return aq.from(rows, columnNames);
    }
    const emptyCols: Record<string, any[]> = {};
    for (const col of columnNames) {
        emptyCols[col] = [];
    }
    return aq.table(emptyCols, columnNames);
}

/** Creates an Error with an optional actionable hint for standalone script diagnostics. */
export function nodeError(message: string, hint?: string): Error {
    const err = new Error(message) as Error & { hint?: string };
    if (hint) err.hint = hint;
    return err;
}

/** Validates that all requested columns exist on the table, throwing a descriptive error if any are missing. */
export function validateColumns(table: aq.internal.Table, requestedCols: string[], context: string): string[] {
    const columnNames = typeof table.columnNames === 'function' ? table.columnNames() : [];
    const missing = requestedCols.filter(c => !columnNames.includes(c));
    if (missing.length > 0) {
        const missingList = missing.map(c => `'${c}'`).join(', ');
        const available = columnNames.length > 0 ? columnNames.join(', ') : '(none)';
        throw nodeError(
            `${context}: column(s) ${missingList} not found (available: ${available})`,
            'Check the column names in your input table or upstream nodes'
        );
    }
    return columnNames;
}

/** Emits opt-in progress updates when running in a runtime that supports gravityDock.progress. */
export function reportProgress(current: number, total: number, label?: string, detail?: string): void {
    if (total <= 0) return;
    const api = (globalThis as any).gravityDock;
    if (api && typeof api.progress === 'function') {
        api.progress(current, total, label, detail);
    }
}
