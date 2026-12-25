import { BaseNode } from '@gravitydock/types';
import * as aq from 'arquero';
import { buildTableFromRows, reportProgress, validateColumns } from '../utils';

export class DeduplicateExactNode extends BaseNode {
    readonly category = { name: 'Cleaning', accent: 'amber-500' } as any;
    readonly typeId = 'deduplicateExact';
    readonly displayName = 'Deduplicate (Exact)';
    readonly description = 'Removes rows with exact duplicate values across all or selected columns, keeping first or last.';
    readonly visible = true;
    readonly inputs = [
        { name: 'Data', acceptsType: 'core:dataframe' }
    ];
    readonly outputs = [
        { name: 'Data', outputType: 'core:dataframe' }
    ];
    readonly properties = [
        {
            name: 'columns',
            label: 'Subset columns (empty for all)',
            type: 'text' as const,
            defaultValue: ''
        },
        {
            name: 'keep',
            label: 'Keep',
            type: 'select' as const,
            options: [
                { label: 'First', value: 'first' },
                { label: 'Last', value: 'last' }
            ],
            defaultValue: 'first'
        }
    ];

    async evaluate(inputs: Record<string, any>, properties: Record<string, any>): Promise<Record<string, any>> {
        const table = inputs['Data'] as aq.internal.Table | undefined;
        if (!table) return {};

        const colsStr = (properties.columns as string) || '';
        const cols = colsStr.split(',').map(c => c.trim()).filter(Boolean);
        const keep = (properties.keep as string) || 'first';

        const columnNames = cols.length > 0
            ? validateColumns(table, cols, 'Deduplicate (Exact)')
            : (typeof table.columnNames === 'function' ? table.columnNames() : []);

        if (keep !== 'last') {
            const newTable = cols.length > 0 ? table.dedupe(...cols) : table.dedupe();
            return { Data: newTable };
        }

        const keyCols = cols.length > 0 ? cols : columnNames;
        const rows = table.objects() as Record<string, any>[];
        const seen = new Set<string>();
        const keepFlags = new Array<boolean>(rows.length).fill(false);
        const trackProgress = rows.length > 500;
        const progressStride = Math.max(1, Math.floor(rows.length / 100));

        for (let i = rows.length - 1, processed = 0; i >= 0; i--, processed++) {
            const row = rows[i];
            const key = JSON.stringify(keyCols.map(c => row[c]));
            if (!seen.has(key)) {
                seen.add(key);
                keepFlags[i] = true;
            }
            if (trackProgress && (processed % progressStride === 0 || i === 0)) {
                reportProgress(processed + 1, rows.length);
            }
        }

        const keptRows = rows.filter((_, idx) => keepFlags[idx]);
        return { Data: buildTableFromRows(keptRows, columnNames) };
    }
}
