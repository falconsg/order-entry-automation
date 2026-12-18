/** Fetch what came with an email, and sort out what can be read. */
import { downloadAttachment, type EmailAttachment } from '../intake/email-intake';
import type { Fetcher } from '../http';
import type { StoredFile } from '../orders/types';

const MAX_FILES = 10;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_CSV_BYTES = 512 * 1024;
/** Claude takes 32 MB per request, and encoding makes files a third larger. The Worker's memory is limited too. */
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
/** Smaller pictures inside a message are usually logos. Larger ones may be a photo of the order. */
const LOGO_BYTES = 100 * 1024;

export interface LoadedFile extends Omit<StoredFile, 'id'> {
  /** Only for files that are read. */
  bytes: Uint8Array | null;
}

/** Names and types come from the sender, so they only decide what to try. */
function kindOf({ name, type }: EmailAttachment): StoredFile['kind'] {
  if (/\.pdf$/i.test(name) || type === 'application/pdf') return 'pdf';
  if (/\.csv$/i.test(name) || type === 'text/csv') return 'csv';
  return 'other';
}

/**
 * Download the PDFs and CSVs, and name everything else that was not read, except logos.
 * Throws when a download fails, so it can be tried again, unless this is the last try.
 */
export async function loadFiles(attachments: EmailAttachment[], fetcher: Fetcher, isLastTry: boolean): Promise<LoadedFile[]> {
  const files: LoadedFile[] = [];
  let total = 0;
  for (const attachment of attachments.filter((a) => !a.inline || kindOf(a) !== 'other' || a.size > LOGO_BYTES)) {
    const kind = kindOf(attachment);
    const file: LoadedFile = { name: attachment.name.slice(0, 200) || 'unnamed file', kind, size: attachment.size, problem: '', bytes: null };
    files.push(file);
    const max = kind === 'pdf' ? MAX_PDF_BYTES : MAX_CSV_BYTES;
    if (kind === 'other') file.problem = 'only PDF and CSV files are read';
    else if (attachment.size > max) file.problem = 'it is too large';
    else if (files.length > MAX_FILES) file.problem = 'the email has too many files';
    else if (total + attachment.size > MAX_TOTAL_BYTES) file.problem = 'the files are too large together';
    else {
      total += attachment.size;
      try {
        file.bytes = await downloadAttachment(attachment, { maxBytes: max, fetcher });
      } catch (error) {
        if (!isLastTry) throw error;
        file.problem = 'it could not be downloaded';
      }
      if (file.bytes && kind === 'pdf' && new TextDecoder('latin1').decode(file.bytes.subarray(0, 5)) !== '%PDF-') {
        file.bytes = null;
        file.problem = 'it is not a real PDF';
      }
    }
  }
  return files;
}

/** CSV files from older spreadsheet programs are often not UTF-8. */
export function csvText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
