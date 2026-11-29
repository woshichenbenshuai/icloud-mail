import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getAllAliases } from "../src/api/admin.js";
import { buildAliasOTPExportText, isAliasOTPExportable } from "../src/utils/aliasOTPExport.js";

const source = await readFile(new URL("../src/views/AccountDetailView.vue", import.meta.url), "utf8");
const ref = (value) => ({ value });
const alias = (id, patch = {}) => ({
  id, accountId: 42, address: `alias-${id}@icloud.com`,
  otpUrlPath: `/api/v1/otp?token=test-${id}`, ...patch,
});

function harness(overrides = {}) {
  const routeId = ref("42");
  const state = {
    account: ref({ id: 42, email: "owner@icloud.com" }),
    loading: ref(false), isCustomMailbox: ref(false), aliases: ref([]),
    appliedAliasQuery: ref(""), aliasEnabledFilter: ref(""), aliasGroupFilter: ref(""),
    selectedAliasRecords: ref(new Map()), exportingAliases: ref(""),
    auth: { state: { username: "admin" } },
  };
  const downloads = [];
  const warnings = [];
  const errors = [];
  const messages = [];
  const names = ["aliasExportScopeKey", "cancelAliasExport", "exportAliasOTP", "replaceAlias"];
  const declarations = names.map((name) => {
    const start = source.match(new RegExp(`^(?:async )?function ${name}\\(`, "m"))?.index;
    assert.notEqual(start, undefined);
    return source.slice(start, source.indexOf("\n}", start) + 2);
  });
  const bindings = {
    ...state, viewActive: true, detailRouteKey: () => routeId.value,
    detailMutationPending: () => Boolean(state.exportingAliases.value),
    location: { origin: "https://mail.example.test" },
    getAllAliases,
    buildAliasOTPExportText, isAliasOTPExportable,
    downloadAliasOTPText: (content, accountName) => downloads.push({ content, accountName }),
    ElMessage: { warning: (message) => warnings.push(message) },
    successMessage: (message) => messages.push(message),
    showRequestError: (error) => errors.push(error),
    ...overrides,
  };
  const functions = new Function(...Object.keys(bindings), `
    let aliasExportAbortController = null;
    ${declarations.join("\n")}
    return { ${names.join(", ")} };
  `)(...Object.values(bindings));
  return { ...state, ...functions, routeId, downloads, warnings, errors, messages };
}

test("selected export includes checked aliases from multiple pages in the four-hyphen format", async () => {
  const page = harness({ getAllAliases: () => assert.fail("selected export must use checked records") });
  page.aliases.value = [alias(1)];
  page.selectedAliasRecords.value = new Map([[1, alias(1)], [21, alias(21)]]);
  await page.exportAliasOTP("selected");
  assert.deepEqual(page.downloads, [{
    accountName: "owner@icloud.com",
    content: "alias-1@icloud.com----https://mail.example.test/api/v1/otp?token=test-1\r\n" +
      "alias-21@icloud.com----https://mail.example.test/api/v1/otp?token=test-21",
  }]);
  assert.equal(page.errors.length, 0);
  assert.equal(page.exportingAliases.value, "");
});

test("filtered export reads every server page with the current account, group, query and status", async (t) => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const requests = [];
  const rows = Array.from({ length: 1002 }, (_, index) => ({
    id: index + 1, account_id: 42, address: `alias-${index + 1}@icloud.com`,
    otp_url_path: `/api/v1/otp?token=test-${index + 1}`,
  }));
  globalThis.fetch = async (url) => {
    const parameters = new URL(String(url), "https://mail.example.test").searchParams;
    requests.push(parameters);
    const offset = Number(parameters.get("offset"));
    const limit = Number(parameters.get("limit"));
    return new Response(JSON.stringify({ data: {
      items: rows.slice(offset, offset + limit), total: rows.length, limit, offset,
      has_more: offset + limit < rows.length,
    } }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const page = harness();
  page.aliasGroupFilter.value = "none";
  page.appliedAliasQuery.value = "team";
  page.aliasEnabledFilter.value = "false";
  await page.exportAliasOTP("filtered");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map((parameters) => parameters.get("offset")), ["0", "1000"]);
  for (const parameters of requests) {
    assert.equal(parameters.get("account_id"), "42");
    assert.equal(parameters.get("group_id"), "none");
    assert.equal(parameters.get("query"), "team");
    assert.equal(parameters.get("enabled"), "false");
  }
  assert.equal(page.downloads.length, 1);
  assert.equal(page.downloads[0].content.split("\r\n").length, 1002);
  assert.equal(page.errors.length, 0);
});

test("export skips pending and legacy mailboxes and reports the skipped count", async () => {
  const page = harness({ getAllAliases: async () => [
    alias(1), alias(2, { otpUrlPath: "" }),
    alias(3, { otpUrlPath: "/api/v1/mail/recent?api_key=legacy-test" }),
  ] });
  await page.exportAliasOTP("filtered");
  assert.equal(page.downloads.length, 1);
  assert.equal(page.downloads[0].content.split("\r\n").length, 1);
  assert.match(page.warnings[0], /跳过 2 个/);
  assert.equal(page.errors.length, 0);
});

test("empty results and failed reads never download an empty or partial TXT", async () => {
  const empty = harness({ getAllAliases: async () => [] });
  await empty.exportAliasOTP("filtered");
  assert.equal(empty.downloads.length, 0);
  assert.equal(empty.warnings.length, 1);
  const failed = harness({ getAllAliases: async () => { throw new Error("test read failure"); } });
  await failed.exportAliasOTP("filtered");
  assert.equal(failed.downloads.length, 0);
  assert.equal(failed.errors.length, 1);
  assert.equal(failed.exportingAliases.value, "");
});

test("changing route, group or administrator discards a delayed export response", async () => {
  for (const change of [
    (page) => { page.routeId.value = "43"; },
    (page) => { page.aliasGroupFilter.value = "12"; },
    (page) => { page.auth.state.username = "another-admin"; },
  ]) {
    let complete;
    const response = new Promise((resolve) => { complete = resolve; });
    const page = harness({ getAllAliases: () => response });
    const pending = page.exportAliasOTP("filtered");
    change(page);
    complete([alias(1)]);
    await pending;
    assert.equal(page.downloads.length, 0);
    assert.equal(page.errors.length, 0);
  }
});

test("cancellation aborts the read and a concurrent click starts no second export", async () => {
  let complete;
  let calls = 0;
  let signal;
  const response = new Promise((resolve) => { complete = resolve; });
  const page = harness({ getAllAliases: (_id, options) => {
    calls += 1;
    signal = options.signal;
    return response;
  } });
  const pending = page.exportAliasOTP("filtered");
  await page.exportAliasOTP("filtered");
  assert.equal(calls, 1);
  page.cancelAliasExport();
  assert.equal(signal.aborted, true);
  complete([alias(1)]);
  await pending;
  assert.equal(page.downloads.length, 0);
  assert.equal(page.exportingAliases.value, "");
});

test("credential changes update selected records before the next export", async () => {
  const page = harness();
  page.selectedAliasRecords.value = new Map([[1, alias(1)]]);
  page.aliases.value = [alias(1)];
  page.replaceAlias(alias(1, { otpUrlPath: "/api/v1/otp?token=rotated-test" }));
  await page.exportAliasOTP("selected");
  assert.match(page.downloads[0].content, /token=rotated-test$/);
});
