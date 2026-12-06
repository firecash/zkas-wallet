// First-run connection choice (desktop only).
//
// A wallet is only as private as the service it asks about its own coins: whoever
// serves the blocks sees which IP is asking for them, and a hosted wallet service
// sees the viewing key too. So the choice is put in front of the user once, at
// first launch, rather than buried in settings — with the engine on this
// computer preselected, because it is the one where nothing leaves the machine.
//
// It is the one "Where your wallet runs" screen (WhereItRuns.tsx) in its first-run form: the
// same three choices and Tor switch as Settings, "On this computer" preselected, applied on
// Continue. Shown once. The answer is remembered; Settings > Where it runs changes it later.

import { LanguageButton } from "./LanguagePicker";
import { WhereItRuns } from "./WhereItRuns";

const CHOSEN_KEY = "node_choice_made";

/** True when the user has not yet been asked which node to use. */
/// Both guarded: they run on the boot path, and a browser with site storage
/// blocked throws from the accessor itself. No record then means "not asked".
export function needsNodeChoice(): boolean {
  try {
    return !localStorage.getItem(CHOSEN_KEY);
  } catch {
    return true;
  }
}

export function markNodeChoiceMade() {
  try {
    localStorage.setItem(CHOSEN_KEY, "1");
  } catch {
    /* storage unavailable — the question is asked again next launch */
  }
}

export function FirstRunNode({ onDone }: { onDone: () => void }) {
  return (
    <div className="lockwrap">
      <LanguageButton compact />
      <div className="card lockcard firstrun">
        <WhereItRuns
          firstRun
          onDone={() => {
            markNodeChoiceMade();
            onDone();
          }}
        />
      </div>
    </div>
  );
}
