import { ExecuteNode } from '@gravitydock/types';
import * as aq from 'arquero';
import { nodeError } from '../utils';
import { parseCsvBytes } from '../csvWorker';

import type { GravityDockAPI } from '@gravitydock/types';

declare const gravityDock: GravityDockAPI;

export class ReadCSVNode extends ExecuteNode {
    readonly category = { name: 'I/O', accent: 'sky-500' } as any;
    readonly typeId = 'readCsv';
    readonly displayName = 'Read CSV';
    readonly description = 'Reads a CSV file from disk into a dataframe using the specified header and delimiter settings.';
    readonly visible = true;
    readonly hydrationPolicy = 'disk-cache' as const;
    readonly cacheKey = { fileProperties: ['filePath'] };
    readonly inputs = [
        { name: 'Path', acceptsType: 'core:path', required: false }
    ];
    readonly outputs = [
        { name: 'Data', outputType: 'core:dataframe' }
    ];
    readonly properties = [
        {
            name: 'filePath',
            label: 'File path',
            type: 'filepath' as const,
            defaultValue: '',
            filters: [{ name: 'CSV Files', extensions: ['csv'] }]
        },
        {
            name: 'hasHeader',
            label: 'Has Header',
            type: 'boolean' as const,
            defaultValue: true
        },
        {
            name: 'delimiter',
            label: 'Delimiter',
            type: 'text' as const,
            defaultValue: ','
        }
    ];

    async evaluate(inputs: Record<string, any>, properties: Record<string, any>): Promise<Record<string, any>> {
        const filePath = (inputs.Path as string) || (properties.filePath as string);
        if (!filePath) return {};
        const nodeId = typeof properties._nodeId === 'string' ? properties._nodeId : undefined;
        const hasHeader = properties.hasHeader !== false;
        const delimiter = properties.delimiter || ',';

        try {
            if (typeof gravityDock.fs.readFileBytes === 'function') {
                const raw = await gravityDock.fs.readFileBytes(filePath);
                const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
                const table = await parseCsvBytes(bytes, {
                    hasHeader,
                    delimiter,
                    nodeId,
                    onProgress: (progress, statusText) => {
                        if (nodeId) {
                            gravityDock.reportProgress?.(nodeId, progress, statusText);
                        }
                    },
                });
                return { Data: table };
            }

            const csvText = await gravityDock.fs.readFile(filePath, 'utf-8');
            const table = aq.fromCSV(csvText, {
                header: hasHeader,
                delimiter
            });
            return { Data: table };
        } catch (err: any) {
            const detail = err && err.message ? err.message : String(err);
            throw nodeError(
                `Failed to read CSV '${filePath}': ${detail}`,
                'Verify the file path exists, is readable UTF-8 CSV, and matches the configured delimiter'
            );
        }
    }
}
