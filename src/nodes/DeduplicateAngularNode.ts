import { BaseNode } from '@gravitydock/types';
import * as aq from 'arquero';
import { angularSeparationRad, angularToleranceToRadians, parseAngleToRadians, parseQuantity } from '../units';
import { buildTableFromRows, nodeError, reportProgress, validateColumns } from '../utils';

interface KeptPoint {
    lon: number;
    lat: number;
    tolRad: number;
}

export class DeduplicateAngularNode extends BaseNode {
    readonly category = { name: 'Cleaning', accent: 'amber-500' } as any;
    readonly typeId = 'deduplicateAngular';
    readonly displayName = 'Deduplicate (Angular)';
    readonly description = 'Removes duplicate coordinate rows within an angular separation tolerance on the sphere.';
    readonly visible = true;
    readonly inputs = [
        { name: 'Data', acceptsType: 'core:dataframe' },
        { name: 'Tolerance', acceptsType: ['core:number', 'core:quantity', 'core:string'] }
    ];
    readonly outputs = [
        { name: 'Data', outputType: 'core:dataframe' }
    ];
    readonly properties = [
        {
            name: 'coordSystem',
            label: 'Coordinate System',
            type: 'select' as const,
            options: [
                { label: 'Lat / Long', value: 'latlon' },
                { label: 'RA / Dec', value: 'radec' }
            ],
            defaultValue: 'latlon'
        },
        {
            name: 'lonColumn',
            label: 'Longitude / RA Column',
            type: 'string' as const,
            defaultValue: 'lon'
        },
        {
            name: 'latColumn',
            label: 'Latitude / Dec Column',
            type: 'string' as const,
            defaultValue: 'lat'
        },
        {
            name: 'coordUnit',
            label: 'Coordinate Unit',
            type: 'select' as const,
            options: [
                { label: 'Degrees', value: 'deg' },
                { label: 'Radians', value: 'rad' },
                { label: 'RA Hours / Dec Degrees', value: 'hours_deg' }
            ],
            defaultValue: 'deg'
        },
        {
            name: 'tolerance',
            label: 'Angular Tolerance',
            type: 'number' as const,
            defaultValue: 1,
            min: 0
        },
        {
            name: 'toleranceUnit',
            label: 'Tolerance Unit',
            type: 'select' as const,
            options: [
                { label: 'Degrees (°)', value: 'deg' },
                { label: 'Arcminutes (\')', value: 'arcmin' },
                { label: 'Arcseconds (")', value: 'arcsec' },
                { label: 'Milliarcseconds (mas)', value: 'mas' },
                { label: 'Radians (rad)', value: 'rad' }
            ],
            defaultValue: 'arcsec'
        },
        {
            name: 'toleranceColumn',
            label: 'Tolerance Column (optional)',
            description: 'Optional column name for per-row angular tolerance (overrides Angular Tolerance)',
            type: 'string' as const,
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

        const lonColumn = ((properties.lonColumn as string) || '').trim();
        const latColumn = ((properties.latColumn as string) || '').trim();
        if (!lonColumn || !latColumn) return { Data: table };

        const toleranceColumn = ((properties.toleranceColumn as string) || '').trim();
        const requiredCols = toleranceColumn ? [lonColumn, latColumn, toleranceColumn] : [lonColumn, latColumn];
        const columnNames = validateColumns(table, requiredCols, 'Deduplicate (Angular)');

        const coordUnit = ((properties.coordUnit as string) || 'deg') as 'deg' | 'rad' | 'hours_deg';
        let tolerance = Math.max(0, Number(properties.tolerance ?? 0));
        let toleranceUnit = (properties.toleranceUnit as string) || 'arcsec';

        if (inputs['Tolerance'] !== undefined && inputs['Tolerance'] !== null) {
            const parsedTol = parseQuantity(inputs['Tolerance']);
            if (!parsedTol) {
                throw nodeError('Deduplicate (Angular): invalid Tolerance input', 'Provide a number or angular quantity like "5 arcsec" or "0.01 deg"');
            }
            tolerance = Math.max(0, parsedTol.value);
            if (parsedTol.unit) {
                toleranceUnit = parsedTol.unit;
            }
        }

        const keep = (properties.keep as string) || 'first';

        if (!Number.isFinite(tolerance)) {
            throw nodeError('Deduplicate (Angular): invalid tolerance', 'Tolerance must be a finite non-negative number');
        }

        const defaultTolRad = angularToleranceToRadians(tolerance, toleranceUnit);

        try {
            const rows = table.objects() as Record<string, any>[];
            const rowTols = new Array<number>(rows.length);
            let maxTolRad = defaultTolRad;

            if (toleranceColumn) {
                maxTolRad = 0;
                for (let i = 0; i < rows.length; i++) {
                    const parsed = parseQuantity(rows[i][toleranceColumn], toleranceUnit);
                    const rad = parsed
                        ? angularToleranceToRadians(Math.max(0, parsed.value), parsed.unit || toleranceUnit)
                        : defaultTolRad;
                    rowTols[i] = rad;
                    if (rad > maxTolRad) maxTolRad = rad;
                }
            } else {
                rowTols.fill(defaultTolRad);
            }

            const binSize = maxTolRad > 0 ? maxTolRad : 1e-9;
            const keepFlags = new Array<boolean>(rows.length).fill(false);
            const buckets = new Map<number, KeptPoint[]>();

            const start = keep === 'last' ? rows.length - 1 : 0;
            const end = keep === 'last' ? -1 : rows.length;
            const step = keep === 'last' ? -1 : 1;
            const trackProgress = rows.length > 500;
            const progressStride = Math.max(1, Math.floor(rows.length / 100));

            for (let i = start, processed = 0; i !== end; i += step, processed++) {
                const row = rows[i];
                const lonRad = parseAngleToRadians(row[lonColumn], coordUnit, true);
                const latRad = parseAngleToRadians(row[latColumn], coordUnit, false);

                if (lonRad === null || latRad === null) {
                    keepFlags[i] = true;
                    continue;
                }

                const rowTolRad = rowTols[i];
                const bin = Math.floor(latRad / binSize);
                let isDuplicate = false;

                for (let b = bin - 1; b <= bin + 1 && !isDuplicate; b++) {
                    const candidates = buckets.get(b);
                    if (!candidates) continue;
                    for (const pt of candidates) {
                        const pairTol = Math.max(rowTolRad, pt.tolRad);
                        if (Math.abs(latRad - pt.lat) > pairTol) continue;
                        if (angularSeparationRad(lonRad, latRad, pt.lon, pt.lat) <= pairTol) {
                            isDuplicate = true;
                            break;
                        }
                    }
                }

                if (!isDuplicate) {
                    keepFlags[i] = true;
                    const list = buckets.get(bin);
                    if (list) {
                        list.push({ lon: lonRad, lat: latRad, tolRad: rowTolRad });
                    } else {
                        buckets.set(bin, [{ lon: lonRad, lat: latRad, tolRad: rowTolRad }]);
                    }
                }
                if (trackProgress && (processed % progressStride === 0 || processed === rows.length - 1)) {
                    reportProgress(processed + 1, rows.length);
                }
            }

            const keptRows = rows.filter((_, idx) => keepFlags[idx]);
            return { Data: buildTableFromRows(keptRows, columnNames) };
        } catch (err: any) {
            throw err instanceof Error ? err : new Error(String(err));
        }
    }
}
