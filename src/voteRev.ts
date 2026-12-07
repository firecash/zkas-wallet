// A revision number for what History's vote rows read from this device's storage: the ballot
// records (vote.ts) and the poll titles (voteActivity.ts). The rows are memoised on their own
// props, so a record that changes under an unchanged row (a ballot settled, voted again, a title
// learnt) would leave the row naming the old choice. HistoryList passes this number to its vote
// rows, which makes them render again whenever it moves. Its own module so History does not
// pull in the voting code to read it.
import { useSyncExternalStore } from "react";

let rev = 0;
const subs = new Set<() => void>();

/** Call after writing a ballot record or the poll titles. */
export function bumpVoteRecordRev(): void {
  rev += 1;
  subs.forEach((f) => f());
}

function subscribe(on: () => void): () => void {
  subs.add(on);
  return () => {
    subs.delete(on);
  };
}

// Another window of this wallet wrote a record or a title.
if (typeof window !== "undefined") {
  try {
    window.addEventListener("storage", (e) => {
      if (e.key === null || e.key === "vote_titles" || e.key.startsWith("vote:")) bumpVoteRecordRev();
    });
  } catch {
    /* no window events */
  }
}

export function voteRecordRev(): number {
  return rev;
}

/** The current revision, re-rendering the caller when it moves. */
export function useVoteRecordRev(): number {
  return useSyncExternalStore(subscribe, voteRecordRev, voteRecordRev);
}
