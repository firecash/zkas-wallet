import { describe, it, expect, beforeEach } from "vitest";
import { forgetChat, nameSkipped, setNameSkipped, setNickname, nickname } from "../src/lib/chatprefs";

// "Post as anon" once is an answer. The empty name it leaves cannot tell "skipped" from "never
// asked", so the prompt used to come back before every message from someone who had skipped it.
describe("chat name prompt", () => {
  beforeEach(() => localStorage.clear());

  it("remembers that the name was skipped", () => {
    expect(nameSkipped()).toBe(false);
    setNickname("");
    setNameSkipped(true);
    expect(nickname()).toBe("");
    expect(nameSkipped()).toBe(true);
  });

  it("turning chat off forgets the skip with the rest", () => {
    setNameSkipped(true);
    forgetChat();
    expect(nameSkipped()).toBe(false);
  });
});
