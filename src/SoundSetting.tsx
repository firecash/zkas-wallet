// Settings > Appearance: the send and receive sounds (see `sounds.ts`). On unless turned off
// here. Turning them on plays the received sound once, so the user hears what they chose; the two
// small buttons under it play either sound again. On the phone the row says the sounds follow
// the silent switch / silent mode, which is where they go when the phone is quiet.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { bgSyncReconfigure } from "./bgsync";
import { isNative } from "./api";
import { playSound, setSoundsOn, soundsOn, type SoundKind } from "./sounds";

export function SoundSetting() {
  const { t } = useTranslation();
  const [on, setOn] = useState(soundsOn());
  const listen = (kind: SoundKind) => (e: React.MouseEvent) => {
    e.preventDefault();
    playSound(kind);
  };
  return (
    <div style={{ marginTop: 14 }}>
      <label className="row" style={{ gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
        <input
          type="checkbox"
          role="switch"
          checked={on}
          style={{ marginTop: 3 }}
          onChange={(e) => {
            setSoundsOn(e.target.checked);
            setOn(e.target.checked);
            // The background worker's payment notifications follow the same switch.
            void bgSyncReconfigure();
            if (e.target.checked) playSound("received");
          }}
        />
        <span>
          <b>{t("soundSetting.title")}</b>
          <br />
          <span className="muted small">{t("soundSetting.detail")}</span>
          {isNative() && (
            <>
              <br />
              <span className="muted small">{t("soundSetting.silentNote")}</span>
            </>
          )}
        </span>
      </label>
      {on && (
        <div className="row muted small" role="group" aria-label={t("soundSetting.listen")} style={{ gap: 14, alignItems: "center", paddingInlineStart: 30 }}>
          <span aria-hidden="true">{t("soundSetting.listen")}</span>
          <button type="button" className="linkbtn" data-sound-preview="sent" onClick={listen("sent")}>
            {t("soundSetting.sent")}
          </button>
          <button type="button" className="linkbtn" data-sound-preview="received" onClick={listen("received")}>
            {t("soundSetting.received")}
          </button>
        </div>
      )}
    </div>
  );
}
