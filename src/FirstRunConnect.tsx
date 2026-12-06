// First-run choice of where the wallet runs, for Android (the desktop equivalent is
// FirstRunNode). The web asks nothing here: it runs on the ZKas wallet service unless the
// welcome screen's "Change" says otherwise.
//
// PRIVACY-FIRST: the app contacts NO server before the user chooses one (owner, 21 Aug). This
// screen renders with zero network activity; "On this phone" is preselected (the
// recommendation) and nothing is applied until Continue. It is the one "Where your wallet
// runs" screen (WhereItRuns.tsx) in its first-run form: node, backup node and fast sync stay
// at their defaults and live under Settings > Where it runs > Advanced.

import { LanguageButton } from "./LanguagePicker";
import { markNodeChoiceMade } from "./FirstRunNode";
import { WhereItRuns } from "./WhereItRuns";

export function FirstRunConnect({ onDone }: { onDone: () => void }) {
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
