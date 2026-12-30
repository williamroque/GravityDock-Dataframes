import * as aq from 'arquero';

const activeWorkers = new Map<string, Worker>();

export function abortCsvWorker(nodeId: string): void {
    const worker = activeWorkers.get(nodeId);
    if (worker) {
        try {
            worker.terminate();
        } catch {}
        activeWorkers.delete(nodeId);
    }
}

function parseInline(bytes: Uint8Array, hasHeader: boolean, delimiter: string): aq.internal.Table {
    const text = new TextDecoder('utf-8').decode(bytes);
    return aq.fromCSV(text, { header: hasHeader, delimiter });
}

function buildWorkerScript(): string {
    return `
function parseCsvChunked(bytes, delimiter, hasHeader) {
    const totalBytes = bytes.byteLength;
    const decoder = new TextDecoder('utf-8');
    const text = decoder.decode(bytes);
    const len = text.length;
    const delimChar = delimiter && delimiter.length > 0 ? delimiter[0] : ',';
    const delimCode = delimChar.charCodeAt(0);
    const quoteCode = 34;
    const crCode = 13;
    const lfCode = 10;

    let pos = 0;
    if (len > 0 && text.charCodeAt(0) === 0xFEFF) {
        pos = 1;
    }

    function readRow() {
        const row = [];
        let field = '';
        let inQuotes = false;
        let fieldStart = pos;
        let sawQuoted = false;

        while (pos < len) {
            const c = text.charCodeAt(pos);
            if (inQuotes) {
                if (c === quoteCode) {
                    if (pos + 1 < len && text.charCodeAt(pos + 1) === quoteCode) {
                        field += text.slice(fieldStart, pos + 1);
                        pos += 2;
                        fieldStart = pos;
                        continue;
                    } else {
                        field += text.slice(fieldStart, pos);
                        inQuotes = false;
                        pos++;
                        fieldStart = pos;
                        continue;
                    }
                }
                pos++;
                continue;
            }

            if (c === quoteCode && pos === fieldStart && !sawQuoted) {
                inQuotes = true;
                sawQuoted = true;
                pos++;
                fieldStart = pos;
                continue;
            }

            if (c === delimCode) {
                row.push(sawQuoted ? field + text.slice(fieldStart, pos) : text.slice(fieldStart, pos));
                pos++;
                field = '';
                fieldStart = pos;
                sawQuoted = false;
                continue;
            }

            if (c === lfCode || c === crCode) {
                row.push(sawQuoted ? field + text.slice(fieldStart, pos) : text.slice(fieldStart, pos));
                if (c === crCode && pos + 1 < len && text.charCodeAt(pos + 1) === lfCode) {
                    pos += 2;
                } else {
                    pos++;
                }
                return row;
            }

            pos++;
        }

        if (pos > fieldStart || row.length > 0 || sawQuoted) {
            row.push(sawQuoted ? field + text.slice(fieldStart, pos) : text.slice(fieldStart, pos));
            return row;
        }
        return null;
    }

    function coerce(val) {
        if (val === '') return null;
        const first = val.charCodeAt(0);
        if ((first >= 48 && first <= 57) || first === 45 || first === 43 || first === 46) {
            const n = Number(val);
            if (!Number.isNaN(n) && val.trim() !== '') return n;
        }
        if (val === 'true') return true;
        if (val === 'false') return false;
        return val;
    }

    self.postMessage({ type: 'progress', progress: 0.1, statusText: 'Decoding CSV (' + (totalBytes / 1048576).toFixed(1) + ' MB)...' });

    let firstRow = null;
    while ((firstRow = readRow()) !== null) {
        if (firstRow.length === 1 && firstRow[0] === '') continue;
        break;
    }
    if (!firstRow) {
        return { columns: [], data: {}, rowCount: 0 };
    }

    let columns;
    const cols = [];
    const seen = new Map();
    if (hasHeader) {
        columns = firstRow.map((raw, idx) => {
            const base = (raw || '').trim() || ('col' + (idx + 1));
            const count = seen.get(base) || 0;
            seen.set(base, count + 1);
            return count === 0 ? base : (base + '_' + count);
        });
    } else {
        columns = firstRow.map((_, idx) => 'col' + (idx + 1));
    }

    for (let i = 0; i < columns.length; i++) {
        cols.push([]);
    }

    let rowCount = 0;
    if (!hasHeader) {
        for (let i = 0; i < columns.length; i++) {
            cols[i].push(i < firstRow.length ? coerce(firstRow[i]) : null);
        }
        rowCount++;
    }

    let lastProgressReport = Date.now();
    let row;
    while ((row = readRow()) !== null) {
        if (row.length === 1 && row[0] === '') continue;
        for (let i = 0; i < columns.length; i++) {
            cols[i].push(i < row.length ? coerce(row[i]) : null);
        }
        rowCount++;
        if ((rowCount & 16383) === 0) {
            const now = Date.now();
            if (now - lastProgressReport >= 120) {
                lastProgressReport = now;
                const frac = len > 0 ? Math.min(0.95, 0.1 + 0.85 * (pos / len)) : 0.95;
                self.postMessage({
                    type: 'progress',
                    progress: frac,
                    statusText: 'Parsing CSV (' + rowCount.toLocaleString() + ' rows)...'
                });
            }
        }
    }

    const colTypes = new Array(columns.length);
    for (let c = 0; c < columns.length; c++) {
        const arr = cols[c];
        let isAllNum = rowCount > 0;
        let hasNull = false;
        for (let i = 0; i < rowCount; i++) {
            const v = arr[i];
            if (v === null) {
                hasNull = true;
            } else if (typeof v !== 'number') {
                isAllNum = false;
                break;
            }
        }
        colTypes[c] = isAllNum && !hasNull ? 'f64' : 'any';
    }

    const data = {};
    const transfers = [];
    for (let c = 0; c < columns.length; c++) {
        if (colTypes[c] === 'f64') {
            const f64 = Float64Array.from(cols[c]);
            data[columns[c]] = f64;
            transfers.push(f64.buffer);
        } else {
            data[columns[c]] = cols[c];
        }
    }

    return { columns, data, rowCount, transfers };
}

self.onmessage = function(e) {
    self.postMessage({ type: 'ready' });
    const { bytes, delimiter, hasHeader } = e.data;
    try {
        const res = parseCsvChunked(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), delimiter, hasHeader);
        self.postMessage({ type: 'done', columns: res.columns, data: res.data, rowCount: res.rowCount }, res.transfers || []);
    } catch (err) {
        self.postMessage({ type: 'error', error: err && err.message ? err.message : String(err) });
    }
};
`;
}

let cachedWorkerUrl: string | null = null;

function getWorkerUrl(): string {
    if (!cachedWorkerUrl) {
        const blob = new Blob([buildWorkerScript()], { type: 'application/javascript' });
        cachedWorkerUrl = URL.createObjectURL(blob);
    }
    return cachedWorkerUrl;
}

export async function parseCsvBytes(
    bytes: Uint8Array,
    options: {
        hasHeader: boolean;
        delimiter: string;
        nodeId?: string;
        onProgress?: (progress: number, statusText?: string) => void;
    }
): Promise<aq.internal.Table> {
    const { hasHeader, delimiter, nodeId, onProgress } = options;

    if (typeof Worker === 'undefined' || bytes.byteLength < 256 * 1024) {
        return parseInline(bytes, hasHeader, delimiter);
    }

    if (nodeId) {
        abortCsvWorker(nodeId);
    }

    const fallbackCopy = bytes.slice();

    return new Promise<aq.internal.Table>((resolve, reject) => {
        let settled = false;
        let workerReady = false;
        let worker: Worker;
        try {
            worker = new Worker(getWorkerUrl());
        } catch {
            try {
                resolve(parseInline(fallbackCopy, hasHeader, delimiter));
            } catch (err) {
                reject(err);
            }
            return;
        }

        if (nodeId) {
            activeWorkers.set(nodeId, worker);
        }

        const cleanup = () => {
            clearTimeout(startupTimer);
            if (nodeId && activeWorkers.get(nodeId) === worker) {
                activeWorkers.delete(nodeId);
            }
            try {
                worker.terminate();
            } catch {}
        };

        const runInlineFallback = () => {
            if (settled) return;
            settled = true;
            cleanup();
            try {
                const table = parseInline(fallbackCopy, hasHeader, delimiter);
                onProgress?.(1, `Loaded ${table.numRows().toLocaleString()} rows`);
                resolve(table);
            } catch (err) {
                reject(err);
            }
        };

        const startupTimer = setTimeout(() => {
            if (!workerReady && !settled) {
                console.warn('[Dataframes] CSV worker did not start within 300ms; falling back to inline parser');
                runInlineFallback();
            }
        }, 300);

        worker.onmessage = (event: MessageEvent<any>) => {
            const msg = event.data;
            if (!msg || settled) return;
            if (msg.type === 'ready') {
                workerReady = true;
                clearTimeout(startupTimer);
            } else if (msg.type === 'progress') {
                workerReady = true;
                clearTimeout(startupTimer);
                onProgress?.(msg.progress, msg.statusText);
            } else if (msg.type === 'done') {
                settled = true;
                cleanup();
                try {
                    const columns: string[] = msg.columns || [];
                    if (columns.length === 0) {
                        resolve(aq.table({}));
                        return;
                    }
                    const table = aq.table(msg.data, columns);
                    onProgress?.(1, `Loaded ${(msg.rowCount || 0).toLocaleString()} rows`);
                    resolve(table);
                } catch (err) {
                    reject(err);
                }
            } else if (msg.type === 'error') {
                settled = true;
                cleanup();
                reject(new Error(msg.error || 'CSV parse failed'));
            }
        };

        worker.onerror = () => {
            if (!workerReady) {
                runInlineFallback();
            } else if (!settled) {
                settled = true;
                cleanup();
                reject(new Error('CSV worker error'));
            }
        };

        try {
            const transferable = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
                ? bytes
                : bytes.slice();
            worker.postMessage(
                { bytes: transferable, delimiter, hasHeader },
                [transferable.buffer]
            );
        } catch {
            runInlineFallback();
        }
    });
}
