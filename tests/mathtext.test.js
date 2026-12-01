// Formulas: powers typed with a caret become raised exponents (the browser part — KaTeX — is checked in Playwright)
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../js/mathtext.js");
const show = parts => parts.map(p => (p.sup != null ? `[${p.sup}]` : p.text)).join("");

test("a caret power becomes a raised exponent", () => {
  assert.equal(show(M.caretSplit("3^n")), "3[n]");
  assert.equal(show(M.caretSplit("PV = FV / (1 + r)^n")), "PV = FV / (1 + r)[n]");
  assert.equal(show(M.caretSplit("x^{n+1} và 10^(-3)")), "x[n+1] và 10[-3]");
  assert.equal(show(M.caretSplit("(1.05)^2.5 rồi e^-rT")), "(1.05)[2.5] rồi e[-rT]");
  assert.equal(show(M.caretSplit("σ^2 và β^2")), "σ[2] và β[2]");
});

test("the end of a sentence is not pulled into the exponent", () => {
  assert.equal(show(M.caretSplit("Giá giảm theo (1 + r)^n. Sau đó")), "Giá giảm theo (1 + r)[n]. Sau đó");
  assert.equal(show(M.caretSplit("x^2, y^3;")), "x[2], y[3];");
});

test("a caret with nothing before it, or a lone caret, stays as typed", () => {
  assert.equal(show(M.caretSplit("^n")), "^n");
  assert.equal(show(M.caretSplit("a ^ b")), "a ^ b");
  assert.equal(show(M.caretSplit("x^^2")), "x^^2");
  assert.equal(show(M.caretSplit("e^(-(r)t)")), "e^(-(r)t)");              // nested brackets: left alone
  assert.equal(show(M.caretSplit("không có mũ")), "không có mũ");
  assert.deepEqual(M.caretSplit(""), [{ text: "" }]);
});

test("without a browser the page helpers do nothing harmful", async () => {
  assert.equal(M.polish("<p>3^n</p>"), "<p>3^n</p>");
  assert.equal(await M.load(), false);
});
