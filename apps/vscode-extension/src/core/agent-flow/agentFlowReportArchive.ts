/**
 * Packaging of the Agent Flow process metrics (#1129): a plain ZIP of the
 * report files (Node's own zlib, no dependency) for the scene's "Export
 * metrics" button, and the files the experiment mode attaches to its export
 * for every Agent Flow session open on this machine.
 */
import * as zlib from 'zlib';
import type { AgentFlowDataset } from './agentFlowModels';
import { agentFlowReportFiles, buildAgentFlowReport, shortHash, type AgentFlowReportOptions } from './agentFlowReport';
import { openAgentFlowDatasets } from './agentFlowService';

let crcTable: Uint32Array | null = null;

/** CRC-32 (IEEE), as the ZIP format wants it. */
export function crc32(data: Uint8Array): number {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n += 1) {
            let c = n;
            for (let k = 0; k < 8; k += 1) { c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
            crcTable[n] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i += 1) { crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8); }
    return (crc ^ 0xffffffff) >>> 0;
}

/** DOS date and time fields of a timestamp (local time, as unzip tools show it). */
function dosDateTime(when: Date): { time: number; date: number } {
    const year = Math.max(1980, when.getFullYear());
    return {
        time: (when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2),
        date: ((year - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
    };
}

/** A ZIP archive (deflated entries, UTF-8 names) of text files. */
export function createZip(files: Readonly<Record<string, string>>, when = new Date()): Buffer {
    const { time, date } = dosDateTime(when);
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const nameBytes = Buffer.from(name, 'utf8');
        const raw = Buffer.from(text, 'utf8');
        const packed = zlib.deflateRawSync(raw);
        const crc = crc32(raw);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(time, 10);
        local.writeUInt16LE(date, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        local.writeUInt16LE(0, 28);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt16LE(time, 12);
        central.writeUInt16LE(date, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBytes, packed);
        centrals.push(central, nameBytes);
        offset += local.length + nameBytes.length + packed.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    const count = Object.keys(files).length;
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}

/** The day where the person is, as the replay file names it. */
function localDate(date: Date): string {
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

/** The base name of an export: the date (no time of day) and the session key. */
export function agentFlowReportBaseName(dataset: AgentFlowDataset, now = Date.now()): string {
    return `agent-flow-metrics-${localDate(new Date(now))}-${shortHash(dataset.session.id)}`;
}

/** What the scene downloads: one ZIP with the report files inside a folder of the same name. */
export function agentFlowReportArchive(dataset: AgentFlowDataset, options: AgentFlowReportOptions = {}, now = Date.now()): { fileName: string; base64: string; bytes: number } {
    const base = agentFlowReportBaseName(dataset, now);
    const files: Record<string, string> = {};
    for (const [name, content] of Object.entries(agentFlowReportFiles(buildAgentFlowReport(dataset, options)))) {
        files[`${base}/${name}`] = content;
    }
    const zip = createZip(files, new Date(now));
    return { fileName: `${base}.zip`, base64: zip.toString('base64'), bytes: zip.length };
}

/**
 * The experiment mode's seam (#1129): the report files of every Agent Flow
 * session open in a scene of this process, flat names prefixed
 * `agent-flow-<session key>-` so several sessions never collide. Empty when
 * no session is open. Never throws: an export must not fail because of it.
 */
export function agentFlowExperimentFiles(options: AgentFlowReportOptions = {}): Record<string, string> {
    const out: Record<string, string> = {};
    for (const dataset of openAgentFlowDatasets()) {
        try {
            const prefix = `agent-flow-${shortHash(dataset.session.id)}-`;
            for (const [name, content] of Object.entries(agentFlowReportFiles(buildAgentFlowReport(dataset, options)))) {
                out[`${prefix}${name.replace(/^agent-flow-/, '')}`] = content;
            }
        } catch {
            // One unreadable dataset leaves the others.
        }
    }
    return out;
}
