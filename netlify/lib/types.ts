export type Status = "open" | "summarizing" | "done" | "failed";

export interface Summary {
  overview: string;
  topics: { title: string; points: string[] }[];
  decisions: string[];
  actionItems: { task: string; owner: string | null; due: string | null }[];
  openQuestions: string[];
}

export interface Meeting {
  id: string;
  title: string;
  language: string;
  createdAt: number;
  endedAt?: number;
  hostKeyHash: string;
  claude: boolean;
  status: Status;
  /** "direct": browsers connect to each other, without LiveKit. */
  mode?: "direct";
  summary?: Summary;
  /** Earlier calls of the same host that Claude may draw on. */
  previous?: string[];
}

export interface Line { id: string; t: number; text: string }
export interface SpeakerLog { name: string; lines: Line[] }
export interface SpokenLine extends Line { identity: string; name: string }
export interface Correction { id: string; t: number; speaker: string; quote: string; correction: string }
export interface CheckState { nextAt: number; seen: Record<string, number> }
