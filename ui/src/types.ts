// Shapes of the server's JSON. Everything here is untrusted text: render it as text only.

export interface CandidateItem {
  id: string;
  state: string;
  headline: string | null;
  employer: string | null;
  place: string | null;
  worktime: string | null;
  publishedUtc: string | null;
  deadlineUtc: string | null;
  url: string | null;
  rating: string | null;
  ratingReason: string | null;
  ratingGaps: string[];
  decisionReason: string | null;
  docStatus: string | null;
  appliedUtc: string | null;
  unpublished: boolean;
  canUndo: boolean;
  stateUtc: string;
}

export interface CandidatePage {
  items: CandidateItem[];
  more: boolean;
}
