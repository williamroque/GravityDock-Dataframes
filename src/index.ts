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

import { sanitizeTable, extractTable } from './utils';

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

gravityDock.onEvaluateNode(async ({ typeId, inputs, properties }: any) => {
    const node = nodes.find(n => n.typeId === typeId);
    if (!node) {
        throw new Error(`Unknown node type: ${typeId}`);
    }

    const deserialize = (obj: any): any => {
        if (!obj) return obj;
        if (typeof obj.numRows === 'function' && typeof obj.objects === 'function') {
            return sanitizeTable(obj);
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
        if (Array.isArray(obj)) return obj.map(deserialize);
        if (typeof obj === 'object') {
            const res: any = {};
            for (const k in obj) res[k] = deserialize(obj[k]);
            return res;
        }
        return obj;
    };

    const serialize = (obj: any): any => {
        if (!obj) return obj;
        if (typeof obj.numRows === 'function' && typeof obj.columnNames === 'function') {
            return {
                __arqueroData: typeof obj.objects === 'function' ? obj.objects() : [],
                columns: obj.columnNames()
            };
        }
        if (Array.isArray(obj)) return obj.map(serialize);
        if (typeof obj === 'object') {
            const res: any = {};
            for (const k in obj) res[k] = serialize(obj[k]);
            return res;
        }
        return obj;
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
