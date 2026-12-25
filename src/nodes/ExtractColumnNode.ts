import { BaseNode } from '@gravitydock/types';
import * as aq from 'arquero';
import { validateColumns } from '../utils';

export class ExtractColumnNode extends BaseNode {
    readonly category = { name: 'Wrangling', accent: 'emerald-500' } as any;
    readonly typeId = 'extractColumn';
    readonly displayName = 'Extract Column';
    readonly description = 'Extracts all values from a single dataframe column into an array.';
    readonly visible = true;
    readonly inputs = [
        { name: 'Data', acceptsType: 'core:dataframe' }
    ];
    readonly outputs = [
        { name: 'Array', outputType: 'core:array' }
    ];
    readonly properties = [
        {
            name: 'columnName',
            label: 'Column Name',
            type: 'text' as const,
            defaultValue: ''
        }
    ];

    async evaluate(inputs: Record<string, any>, properties: Record<string, any>): Promise<Record<string, any>> {
        const table = inputs['Data'] as aq.internal.Table | undefined;
        if (!table) return {};
        
        const colName = properties.columnName as string;
        if (!colName) return {};

        validateColumns(table, [colName], 'Extract Column');
        const arr = table.array(colName);
        return { Array: Array.from(arr) };
    }
}
