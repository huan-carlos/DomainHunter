import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCsv, serializeCsv, escapeCsvCell, unguardCell } from "./csv.ts";

describe("parseCsv", () => {
  it("parses header and rows with comma separator and line numbers", () => {
    const r = parseCsv("domain,priority\na.com.br,HIGH\nb.com.br,LOW\n");
    assert.deepEqual(r.header, ["domain", "priority"]);
    assert.deepEqual(r.rows, [
      { line: 2, cells: ["a.com.br", "HIGH"] },
      { line: 3, cells: ["b.com.br", "LOW"] },
    ]);
  });

  it("detects semicolon separator, strips BOM and skips blank lines", () => {
    const r = parseCsv("\uFEFFDomain;Priority\r\n\r\na.com.br;HIGH\r\n\r\nb.com.br;LOW");
    assert.deepEqual(r.header, ["domain", "priority"]);
    assert.deepEqual(r.rows.map((x) => x.line), [3, 5]);
    assert.deepEqual(r.rows[1]?.cells, ["b.com.br", "LOW"]);
  });

  it("handles quotes, escaped quotes, embedded separators and newlines", () => {
    const r = parseCsv('domain,note\n"a.com.br","he said ""hi"", ok"\n"b.com.br","l1\nl2"\nc.com.br,x');
    assert.equal(r.rows[0]?.cells[1], 'he said "hi", ok');
    assert.equal(r.rows[1]?.cells[1], "l1\nl2");
    assert.equal(r.rows[2]?.line, 5);
  });

  it("returns empty header for empty input", () => {
    assert.deepEqual(parseCsv("").header, []);
  });
});

describe("serializeCsv", () => {
  it("escapes cells and guards against formula injection", () => {
    assert.equal(escapeCsvCell("=1+1"), "'=1+1");
    assert.equal(escapeCsvCell("+x"), "'+x");
    assert.equal(escapeCsvCell("-x"), "'-x");
    assert.equal(escapeCsvCell("@x"), "'@x");
    assert.equal(escapeCsvCell('a,"b"'), '"a,""b"""');
    assert.equal(escapeCsvCell(null), "");
    assert.equal(serializeCsv(["a", "b"], [["1", "=2"]]), "a,b\r\n1,'=2\r\n");
  });

  it("round-trips through parseCsv", () => {
    const text = serializeCsv(["domain", "note"], [["a.com.br", 'x,"y"\nz']]);
    assert.equal(parseCsv(text).rows[0]?.cells[1], 'x,"y"\nz');
  });
});

describe("formula guard round-trip (B4)", () => {
  const originals = [
    "=1+1", "+1", "-1", "@SUM(A1)", "\tcmd", "\rcmd", "\r\ncmd",
    "'=x", "''=x", "'+x", "'\tx", // legitimate leading apostrophe before a dangerous char
    "'abc", "'", "''", "'normal", "plain", "a'=b", "", " =x",
  ];
  for (const original of originals) {
    it(`restores ${JSON.stringify(original)} exactly`, () => {
      const csv = serializeCsv(["domain", "notes"], [["a.com.br", original]]);
      const cell = parseCsv(csv).rows[0]!.cells[1]!;
      assert.equal(unguardCell(cell), original);
    });
  }

  it("guards tab and carriage-return starts, and only prefixes when needed", () => {
    assert.equal(escapeCsvCell("\tx"), "'\tx");
    assert.equal(escapeCsvCell("\rx"), '"\'\rx"');
    assert.equal(escapeCsvCell("'abc"), "'abc");
    assert.equal(escapeCsvCell("'=x"), "''=x");
  });
});
