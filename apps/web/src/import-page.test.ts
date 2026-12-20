import { test } from "node:test";
import assert from "node:assert/strict";
import { renderImportPage, toImportCsv } from "./import-page.ts";

test("toImportCsv adds the header to a plain list and keeps line numbers", () => {
  const r = toImportCsv("a.com.br\n\n b.com.br \r\n");
  assert.equal(r.headerAdded, true);
  assert.equal(r.csv, 'domain\n"a.com.br"\n\n"b.com.br"\n');
});

test("toImportCsv keeps CSV that already has a domain header", () => {
  const r = toImportCsv("\uFEFFDomain;priority\na.com.br;HIGH\n");
  assert.equal(r.headerAdded, false);
  assert.equal(r.csv, "Domain;priority\na.com.br;HIGH\n");
});

test("renderImportPage renders form, file upload and links", () => {
  const html = renderImportPage({ actionBase: "/app" });
  assert.match(html, /action="\/app\/domains\/import"/);
  assert.match(html, /<textarea[^>]*name="list"/);
  assert.match(html, /type="file"/);
  assert.match(html, /href="\/app\/domains\/export\?format=csv"/);
});

test("renderImportPage shows the per-item report escaped", () => {
  const html = renderImportPage({
    actionBase: "",
    value: "x",
    results: [
      { domain: "a.com.br", status: "created", id: "1", line: 2 },
      { domain: "<b>.com", status: "invalid", error: "inválido <x>", line: 3 },
      { domain: "c.com.br", status: "duplicate", id: "3", line: 4 },
    ],
    lineOffset: 1,
  });
  assert.match(html, /data-testid="import-report"/);
  assert.match(html, /1 criado/);
  assert.match(html, /1 duplicado/);
  assert.match(html, /1 inválido/);
  assert.match(html, /&lt;b&gt;\.com/);
  assert.match(html, /inválido &lt;x&gt;/);
  assert.match(html, /<td>1<\/td>/); // line 2 minus offset 1
});
