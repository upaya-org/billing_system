import type { JournalStatus } from '../../api/documents';
import type { BadgeTone } from '../../components/Feedback';

const TONES: Record<JournalStatus, BadgeTone> = { Draft: 'neutral', Submitted: 'info', Rejected: 'bad', Discarded: 'neutral', Issued: 'good', Reversed: 'warn' };
export const journalStatusTone = (s: JournalStatus): BadgeTone => TONES[s];
