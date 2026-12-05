import type { TextareaHTMLAttributes } from "react";
import { useConcealWhenAway, useSecureScreen } from "../screenprivacy";

/**
 * A field a recovery phrase or seed is TYPED into (import, recover, "enter your phrase to
 * sign"). While it is on screen the window carries FLAG_SECURE (Android: no screenshots,
 * recordings or switcher thumbnail), and its text is blurred while the window is away
 * (everywhere), exactly like the screens that SHOW a phrase. The autocorrect and spelling
 * helpers stay off, so the phrase never reaches a keyboard dictionary.
 */
export function SecretTextarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ready = useSecureScreen(true);
  const away = useConcealWhenAway() || !ready;
  return (
    <textarea
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      {...rest}
      className={[className, away ? "secret-concealed" : ""].filter(Boolean).join(" ") || undefined}
    />
  );
}
