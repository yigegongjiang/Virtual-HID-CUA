import { describe, expect, test } from "bun:test";

import { pbcopyEnv } from "./actions.ts";

describe("pbcopyEnv", () => {
  test("forces UTF-8 when launched without a UTF-8 locale", () => {
    expect(pbcopyEnv({ LANG: "C", LC_CTYPE: undefined, LC_ALL: "C" })).toEqual({
      LANG: "en_US.UTF-8",
      LC_CTYPE: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
    });
  });

  test("preserves an existing UTF-8 locale", () => {
    expect(pbcopyEnv({ LANG: "ja_JP.UTF-8", LC_CTYPE: "ja_JP.UTF-8", LC_ALL: undefined })).toEqual({
      LANG: "ja_JP.UTF-8",
      LC_CTYPE: "ja_JP.UTF-8",
      LC_ALL: "ja_JP.UTF-8",
    });
  });
});
