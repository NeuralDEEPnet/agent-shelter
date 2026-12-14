// Offline acceptance examples only. Use trusted, authenticated inputs.
// Production must also reserve funds and consume quote IDs atomically.
import test from 'node:test';
import assert from 'node:assert/strict';

function matchesApproval(approval, quote, now) {
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  return ['buyer','seller','service','currency','termsDigest','quoteId'].every(
    k => typeof approval[k] === 'string' && approval[k].trim() && approval[k] === quote[k]
  ) && valid(now) && valid(approval.until) && valid(quote.until)
    && now < Math.min(approval.until, quote.until)
    && valid(approval.limitMinor) && valid(quote.totalMinor)
    && quote.totalMinor <= approval.limitMinor;
}

const identity = {buyer:'studio',seller:'demo',service:'trim-review',
  currency:'EUR',termsDigest:'fixture-v1',quoteId:'q1'};
const approval = {...identity,limitMinor:100,until:20};
const quote = {...identity,totalMinor:100,until:15};
test('exact limit', () => assert.equal(matchesApproval(approval,quote,10),true));
for (const key of Object.keys(identity)) {
  test('changed '+key, () => assert.equal(matchesApproval(approval,{...quote,[key]:'changed'},10),false));
}
for (const totalMinor of [101,-1,0.5,'100',NaN,Infinity]) {
  test('invalid or excess amount '+totalMinor, () =>
    assert.equal(matchesApproval(approval,{...quote,totalMinor},10),false));
}
test('expired quote', () => assert.equal(matchesApproval(approval,quote,15),false));
test('expired approval', () => assert.equal(matchesApproval({...approval,until:10},quote,10),false));
