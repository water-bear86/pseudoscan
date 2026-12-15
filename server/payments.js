import { isAddress } from './names.js';
import { isSignature, SYSTEM_PROGRAM } from './transfers.js';

const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

// Draft only. Assumes a trusted server order with a unique memo, Unix seconds,
// and a server-fetched finalized jsonParsed receipt. Matching does not establish
// finality or atomically redeem the invoice and signature. No access is granted.
export function matchesPaymentReceipt(order, signature, tx) {
  const { payer, recipient, lamports, memo, startsAt, expiresAt } = order || {};
  if (!isAddress(payer) || !isAddress(recipient) || payer === recipient ||
      !Number.isSafeInteger(lamports) || lamports <= 0 || typeof memo !== 'string' || !memo.trim() ||
      !Number.isSafeInteger(startsAt) || startsAt <= 0 || !Number.isSafeInteger(expiresAt) ||
      !Number.isSafeInteger(tx?.blockTime) || tx.blockTime < startsAt || tx.blockTime >= expiresAt)
    return false;

  const { meta, transaction } = tx;
  const { accountKeys, instructions } = transaction?.message || {};
  if (!isSignature(signature) || !Array.isArray(transaction?.signatures) || transaction.signatures[0] !== signature ||
      !Number.isSafeInteger(tx.slot) || tx.slot <= 0 || meta?.err !== null ||
      !Array.isArray(meta.innerInstructions) || meta.innerInstructions.length ||
      !Array.isArray(meta.preBalances) || !Array.isArray(meta.postBalances) ||
      !Array.isArray(accountKeys) || !accountKeys.some(k => k?.pubkey === payer && k.signer === true) ||
      !Array.isArray(instructions) || instructions.length !== 2) return false;

  const transfer = instructions.find(ix => ix?.programId === SYSTEM_PROGRAM);
  const reference = instructions.find(ix => ix?.programId === MEMO_PROGRAM);
  const info = transfer?.parsed?.info;
  if (transfer?.parsed?.type !== 'transfer' || info?.source !== payer || info.destination !== recipient ||
      info.lamports !== lamports || reference?.parsed !== memo) return false;

  const index = accountKeys.findIndex(k => k?.pubkey === recipient);
  const before = meta.preBalances[index], after = meta.postBalances[index];
  return index >= 0 && Number.isSafeInteger(before) && before >= 0 &&
    Number.isSafeInteger(after) && after - before === lamports;
}
