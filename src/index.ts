import { ReadCSVNode } from './nodes/ReadCSVNode';
import { ReadExcelNode } from './nodes/ReadExcelNode';
import { TableInfoNode } from './nodes/TableInfoNode';
import { SelectColumnsNode } from './nodes/SelectColumnsNode';
import { DropColumnsNode } from './nodes/DropColumnsNode';
import { RenameColumnsNode } from './nodes/RenameColumnsNode';
import { MutateColumnNode } from './nodes/MutateColumnNode';
import { CastTypeNode } from './nodes/CastTypeNode';
import { FilterRowsNode } from './nodes/FilterRowsNode';
import { SortRowsNode } from './nodes/SortRowsNode';
import { DropDuplicatesNode } from './nodes/DropDuplicatesNode';
import { DeduplicateExactNode } from './nodes/DeduplicateExactNode';
import { DeduplicateAngularNode } from './nodes/DeduplicateAngularNode';
import { DeduplicateToleranceNode } from './nodes/DeduplicateToleranceNode';
import { HandleMissingValuesNode } from './nodes/HandleMissingValuesNode';
import { ExtractColumnNode } from './nodes/ExtractColumnNode';
import { FromArrayNode } from './nodes/FromArrayNode';
import { PackColumnsNode } from './nodes/PackColumnsNode';
import { GroupByNode } from './nodes/GroupByNode';
import { MergeNode } from './nodes/MergeNode';
import { ConcatNode } from './nodes/ConcatNode';
import { PivotNode } from './nodes/PivotNode';
import { DescribeNode } from './nodes/DescribeNode';
import { WriteCSVNode } from './nodes/WriteCSVNode';
import { WriteExcelNode } from './nodes/WriteExcelNode';
import { WriteJSONNode } from './nodes/WriteJSONNode';
import { ShowTableNode } from './nodes/ShowTableNode';
import { ParseLocaleNumberNode } from './nodes/ParseLocaleNumberNode';
import { TableEditorNode } from './nodes/TableEditorNode';
import { SliceNode } from './nodes/SliceNode';
import { SetHeaderNode } from './nodes/SetHeaderNode';
import { AsMarkdownNode } from './nodes/AsMarkdownNode';
import type { GravityDockAPI } from '@gravitydock/types';
import * as aq from 'arquero';
import * as XLSX from 'xlsx';

import { sanitizeTable, extractTable } from './utils';
import { dataframeStore, isDataframeRef, DATAFRAMES_PACKAGE_ID } from './store';
import { abortCsvWorker } from './csvWorker';

declare const gravityDock: GravityDockAPI;

const nodes = [
    new ReadCSVNode(),
    new ReadExcelNode(),
    new TableInfoNode(),
    new SelectColumnsNode(),
    new DropColumnsNode(),
    new RenameColumnsNode(),
    new MutateColumnNode(),
    new CastTypeNode(),
    new FilterRowsNode(),
    new SortRowsNode(),
    new DropDuplicatesNode(),
    new DeduplicateExactNode(),
    new DeduplicateAngularNode(),
    new DeduplicateToleranceNode(),
    new HandleMissingValuesNode(),
    new ExtractColumnNode(),
    new FromArrayNode(),
    new PackColumnsNode(),
    new GroupByNode(),
    new MergeNode(),
    new ConcatNode(),
    new PivotNode(),
    new DescribeNode(),
    new WriteCSVNode(),
    new WriteExcelNode(),
    new WriteJSONNode(),
    new ShowTableNode(),
    new ParseLocaleNumberNode(),
    new TableEditorNode(),
    new SliceNode(),
    new SetHeaderNode(),
    new AsMarkdownNode()
];

const serializableNodes = nodes.map(n => ({
    typeId: n.typeId,
    displayName: n.displayName,
    description: n.description,
    category: n.category,
    nodeInterface: n.nodeInterface,
    visible: n.visible,
    inputs: n.inputs,
    outputs: n.outputs,
    properties: n.properties,
    dynamicInputs: n.dynamicInputs,
    dynamicOutputs: n.dynamicOutputs
}));

gravityDock.registerNodes(serializableNodes);

gravityDock.onAbortNode?.((nodeId: string) => {
    abortCsvWorker(nodeId);
});

gravityDock.onReleaseRefs?.((ids: string[]) => {
    dataframeStore.release(ids);
});

function sliceTableRows(
    table: aq.internal.Table,
    offset: number,
    limit: number,
    sortBy?: string,
    sortDir?: 'asc' | 'desc'
) {
    const columns = table.columnNames();
    let working = table;
    if (sortBy && columns.includes(sortBy)) {
        working = sortDir === 'desc' ? table.orderby(aq.desc(sortBy)) : table.orderby(sortBy);
    }
    const numRows = working.numRows();
    const start = Math.max(0, Math.min(numRows, Math.floor(offset || 0)));
    const end = Math.max(start, Math.min(numRows, start + Math.max(1, Math.floor(limit || 200))));
    const rows: Record<string, unknown>[] = [];
    for (let i = start; i < end; i++) {
        const row: Record<string, unknown> = {};
        for (const col of columns) {
            const val = working.get(col, i);
            if (val instanceof Date) row[col] = val.toISOString();
            else if (typeof val === 'bigint') row[col] = val.toString();
            else row[col] = val;
        }
        rows.push(row);
    }
    return { columns, numRows, offset: start, rows };
}

gravityDock.onEvaluateNode(async ({ typeId, inputs, properties }: any) => {
    if (typeId === 'dataframes.__resolveArrow') {
        const raw = inputs?.Data;
        const table = isDataframeRef(raw) ? dataframeStore.get(raw) : extractTable(raw);
        if (!table) {
            return { empty: true };
        }
        let target = table;
        const reqCols: string[] | undefined = Array.isArray(properties?.columns) && properties.columns.length > 0
            ? properties.columns.filter((c: string) => table.columnNames().includes(c))
            : undefined;
        if (reqCols && reqCols.length > 0) {
            target = table.select(reqCols);
        }
        const arrow = typeof target.toArrowBuffer === 'function'
            ? target.toArrowBuffer()
            : (target as any).toArrowIPC();
        return {
            __arqueroArrow: arrow,
            columns: target.columnNames(),
            numRows: target.numRows(),
        };
    }

    if (typeId === 'dataframes.__resolveColumns') {
        const raw = inputs?.Data;
        const table = isDataframeRef(raw) ? dataframeStore.get(raw) : extractTable(raw);
        if (!table) {
            return { empty: true };
        }
        const allCols = table.columnNames();
        const reqCols: string[] = Array.isArray(properties?.columns) && properties.columns.length > 0
            ? properties.columns.filter((c: string) => allCols.includes(c))
            : allCols;
        const colMap: Record<string, any> = {};
        for (const col of reqCols) {
            colMap[col] = table.array(col);
        }
        return {
            __arqueroCols: colMap,
            columns: reqCols,
            numRows: table.numRows(),
        };
    }

    if (typeId === 'dataframes.__sliceRows') {
        const raw = inputs?.Data;
        const table = isDataframeRef(raw) ? dataframeStore.get(raw) : extractTable(raw);
        if (!table) {
            return { columns: [], numRows: 0, offset: 0, rows: [] };
        }
        return sliceTableRows(table, properties?.offset ?? 0, properties?.limit ?? 200, properties?.sortBy, properties?.sortDir);
    }

    if (typeId === 'dataframes.__exportToFile') {
        const raw = inputs?.Data;
        const table = isDataframeRef(raw) ? dataframeStore.get(raw) : extractTable(raw);
        if (!table) {
            throw new Error('No dataframe data available to export.');
        }
        const format = String(properties?.format || 'csv').toLowerCase();
        const filePath = String(properties?.filePath || '');
        if (!filePath) {
            throw new Error('Export file path is required.');
        }
        if (format === 'csv') {
            const csv = table.toCSV();
            await gravityDock.fs.writeFile(filePath, csv);
            return { ok: true, filePath };
        }
        if (format === 'xlsx') {
            const objects = table.objects();
            const worksheet = XLSX.utils.json_to_sheet(objects);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, 'Sheet1');
            const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
            if (typeof gravityDock.fs.writeFileBytes === 'function') {
                await gravityDock.fs.writeFileBytes(filePath, new Uint8Array(buffer));
            } else {
                const base64 = XLSX.write(workbook, { bookType: 'xlsx', type: 'base64' });
                await gravityDock.fs.writeFile(filePath, base64);
            }
            return { ok: true, filePath };
        }
        throw new Error(`Unsupported export format: ${format}`);
    }

    if (typeId === 'dataframes.__releaseRefs') {
        const ids = Array.isArray(properties?.ids) ? properties.ids : [];
        return { released: dataframeStore.release(ids) };
    }

    if (typeId === 'dataframes.__ingestArrow') {
        const rawArrow = inputs?.Arrow;
        const bytes = rawArrow instanceof Uint8Array
            ? rawArrow
            : (rawArrow instanceof ArrayBuffer ? new Uint8Array(rawArrow) : null);
        if (!bytes) {
            throw new Error('Invalid Arrow buffer.');
        }
        const table = sanitizeTable(aq.fromArrow(bytes));
        return { Data: dataframeStore.put(table) };
    }

    if (typeId === 'dataframes.__storeStats') {
        return dataframeStore.stats();
    }

    const node = nodes.find(n => n.typeId === typeId);
    if (!node) {
        throw new Error(`Unknown node type: ${typeId}`);
    }

    const deserialize = (obj: any): any => {
        if (!obj || typeof obj !== 'object') return obj;
        if (typeof obj.numRows === 'function' && typeof obj.objects === 'function') {
            return sanitizeTable(obj);
        }
        if (isDataframeRef(obj) && obj.ownerPackageId === DATAFRAMES_PACKAGE_ID) {
            return sanitizeTable(dataframeStore.get(obj));
        }
        if (obj.__arqueroArrow instanceof Uint8Array) {
            try {
                return sanitizeTable(aq.fromArrow(obj.__arqueroArrow));
            } catch {
                return obj;
            }
        }
        if (obj.__arqueroCols && typeof obj.__arqueroCols === 'object') {
            try {
                return sanitizeTable(aq.table(obj.__arqueroCols, obj.columns));
            } catch {
                return obj;
            }
        }
        if (obj.__arqueroData) {
            try {
                const table = Array.isArray(obj.__arqueroData)
                    ? aq.from(obj.__arqueroData, obj.columns)
                    : aq.table(obj.__arqueroData, obj.columns);
                return sanitizeTable(table);
            } catch {
                return obj;
            }
        }
        if (obj._data && typeof obj._data === 'object') {
            try {
                return sanitizeTable(aq.table(obj._data, obj._names));
            } catch {
                return obj;
            }
        }
        if (obj.type === 'core:dataframe' && obj.content) {
            return deserialize(obj.content);
        }
        if (ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) return obj;
        if (Array.isArray(obj)) return obj.map(deserialize);
        const res: any = {};
        for (const k in obj) res[k] = deserialize(obj[k]);
        return res;
    };

    const serialize = (obj: any): any => {
        if (!obj || typeof obj !== 'object') return obj;
        if (typeof obj.numRows === 'function' && typeof obj.columnNames === 'function') {
            return dataframeStore.put(obj);
        }
        if (isDataframeRef(obj)) return obj;
        if (ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) return obj;
        if (Array.isArray(obj)) return obj.map(serialize);
        const res: any = {};
        for (const k in obj) res[k] = serialize(obj[k]);
        return res;
    };

    const parsedInputs = deserialize(inputs);
    if (node.inputs) {
        for (const inputDef of node.inputs) {
            const accepts = Array.isArray(inputDef.acceptsType) ? inputDef.acceptsType : [inputDef.acceptsType];
            if (accepts.includes('core:dataframe')) {
                const val = parsedInputs[inputDef.name];
                if (val !== undefined && val !== null) {
                    const extracted = extractTable(val);
                    if (extracted) {
                        parsedInputs[inputDef.name] = extracted;
                    }
                }
            }
        }
    }

    const result = await node.evaluate(parsedInputs, properties);
    return serialize(result);
});
