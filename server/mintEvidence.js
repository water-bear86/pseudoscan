import { isAddress } from './names.js';
import { isSignature, SKIP, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022 } from './transfers.js';

// InitializeMint does not require the mint authority's signature. Keep these
// transaction roles separate from launchpad creators and the shared Dev cache.
export function readMintEvidence(tx, mint) {
  const msg = tx?.transaction?.message;
  const signature = tx?.transaction?.signatures?.[0];
  if (
    tx?.meta?.err !== null || !isSignature(signature) || !isAddress(mint) ||
    !Array.isArray(msg?.instructions) || !Array.isArray(msg.accountKeys) ||
    !msg.accountKeys.some(k => k?.pubkey === mint)
  ) return null;

  const signers = new Set(msg.accountKeys.filter(k => k?.signer === true).map(k => k.pubkey));
  const created = new Set([mint]);
  let init;
  function inspect(ix) {
    const { type, info } = ix?.parsed || {};
    if (!info) return;
    if (ix.programId === SYSTEM_PROGRAM && (type === 'createAccount' || type === 'createAccountWithSeed')) {
      created.add(info.newAccount);
      return;
    }
    if (ix.programId !== TOKEN_PROGRAM && ix.programId !== TOKEN_2022) return;
    if (type !== 'initializeMint' && type !== 'initializeMint2') return;
    created.add(info.mint);
    if (info.mint !== mint || !isAddress(info.mintAuthority)) return;
    init = { ...info, tokenProgram: ix.programId === TOKEN_2022 ? 'Token-2022' : 'SPL Token' };
  }
  msg.instructions.forEach(inspect);
  for (const group of Array.isArray(tx.meta.innerInstructions) ? tx.meta.innerInstructions : []) {
    if (!Number.isInteger(group?.index) || !msg.instructions[group.index]) continue;
    if (Array.isArray(group.instructions)) group.instructions.forEach(inspect);
  }
  if (!init) return null;

  // A mint or a newly allocated pool account can sign the same transaction.
  // Never offer those new accounts as wallet leads just because they signed.
  const accounts = new Map();
  function add(address, role) {
    if (!isAddress(address) || SKIP.has(address) || address === mint) return;
    if (!accounts.has(address)) accounts.set(address, { address, roles: [], signed: signers.has(address) });
    accounts.get(address).roles.push(role);
  }
  add(init.mintAuthority, 'Initial mint authority');
  add(init.freezeAuthority, 'Initial freeze authority');
  const payer = msg.accountKeys[0]?.pubkey;
  if (signers.has(payer)) add(payer, 'Fee payer');
  for (const signer of signers) {
    if (!created.has(signer) && !accounts.has(signer)) add(signer, 'Other signer');
  }
  return {
    signature,
    createdAt: Number.isSafeInteger(tx.blockTime) && tx.blockTime > 0 ? tx.blockTime : null,
    mintEvidence: { tokenProgram: init.tokenProgram, accounts: [...accounts.values()] },
  };
}
