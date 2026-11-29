import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAliasOTPExportText,
  downloadAliasOTPText,
  isAliasOTPExportable,
} from "../src/utils/aliasOTPExport.js";

const origin = "https://mail.example.test";

test("OTP exportability only checks the current OTP path", () => {
  assert.equal(isAliasOTPExportable({ otpUrlPath: "/api/v1/otp?token=x" }), true);
  assert.equal(isAliasOTPExportable({ otpUrlPath: "/api/v1/mail/recent?api_key=x" }), false);
  assert.equal(isAliasOTPExportable({ otpUrlPath: "https://mail.example.test/api/v1/otp?token=x" }), false);
  assert.equal(isAliasOTPExportable({ otpUrlPath: "/api/v1/otp" }), false);
  assert.equal(isAliasOTPExportable({ otpUrlPath: "/api/v1/otp?" }), true);
});

test("builds CRLF four-hyphen export with trimmed addresses and no header", () => {
  assert.equal(
    buildAliasOTPExportText([
      { address: " first@icloud.com ", otpUrlPath: "/api/v1/otp?token=one" },
      { address: "second@icloud.com", otpUrlPath: "/api/v1/otp?token=two%2Btwo" },
    ], origin),
    "first@icloud.com----https://mail.example.test/api/v1/otp?token=one\r\nsecond@icloud.com----https://mail.example.test/api/v1/otp?token=two%2Btwo",
  );
  assert.equal(buildAliasOTPExportText([], origin), "");
});

test("rejects malformed rows and unsafe OTP URLs", () => {
  assert.throws(() => buildAliasOTPExportText([{ address: "a\nb", otpUrlPath: "/api/v1/otp?token=x" }], origin));
  assert.throws(() => buildAliasOTPExportText([{ address: "a", otpUrlPath: "/api/v1/otp?token=x&extra=y" }], origin));
  assert.throws(() => buildAliasOTPExportText([{ address: "a", otpUrlPath: "https://attacker.example/api/v1/otp?token=x" }], origin));
  assert.throws(() => buildAliasOTPExportText("not-an-array", origin));
});

test("TXT download preserves the exact bytes and releases temporary browser resources", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const content = buildAliasOTPExportText([
    { address: "first@icloud.com", otpUrlPath: "/api/v1/otp?token=test" },
  ], origin);
  let blob;
  let appended;
  let clicked = false;
  let removed = false;
  const revoked = [];
  const anchor = {
    style: {},
    click() { clicked = true; },
    remove() { removed = true; },
  };
  downloadAliasOTPText(content, "../owner:account/", {
    document: {
      body: { appendChild(node) { appended = node; } },
      createElement: () => anchor,
    },
    url: {
      createObjectURL(value) { blob = value; return "blob:test-export"; },
      revokeObjectURL(value) { revoked.push(value); },
    },
  });
  assert.equal(await blob.text(), content);
  assert.equal(blob.type, "text/plain;charset=utf-8");
  assert.equal(appended, anchor);
  assert.equal(anchor.href, "blob:test-export");
  assert.match(anchor.download, /-otp\.txt$/);
  assert.doesNotMatch(anchor.download, /[<>:"/\\|?*\x00-\x1f]/);
  assert.equal(clicked, true);
  assert.equal(removed, true);
  assert.deepEqual(revoked, []);
  t.mock.timers.tick(1000);
  assert.deepEqual(revoked, ["blob:test-export"]);
});

test("failed downloads still remove the anchor and release the object URL", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let removed = false;
  let revoked = false;
  assert.throws(() => downloadAliasOTPText("test", "account", {
    document: {
      body: { appendChild() {} },
      createElement: () => ({
        style: {},
        click() { throw new Error("test download failure"); },
        remove() { removed = true; },
      }),
    },
    url: { createObjectURL: () => "blob:test-export", revokeObjectURL() { revoked = true; } },
  }), /test download failure/);
  assert.equal(removed, true);
  t.mock.timers.tick(1000);
  assert.equal(revoked, true);
});
