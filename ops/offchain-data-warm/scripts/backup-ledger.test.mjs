/**
 * node:test suite for the backup watcher (#1469, #1473).
 *
 * Two layers. The rules in `lib/ledger-rules.mjs` are pinned one by one, each
 * problem the watcher pages on with a case that raises it and a case that
 * must not. Then whole runs of `runWatcher` go against an in-memory B2 that
 * keeps versions, hide markers, file info and compliance retention the way
 * the real one does, so the run's own writes are read back through the same
 * listing a later run would see.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { authorize, isBackblazeHost, isMasterKey, keyScopeDrift, requireScope } from './lib/b2-native.mjs';
import { fakeB2 as makeFakeB2 } from './test-helpers/fake-b2.mjs';
import {
  ENTRY_RETENTION_DAYS,
  NOT_DIGESTED,
  boundedKeys,
  LEGACY_FORMAT,
  MANIFEST_GRACE_MS,
  YEARLY_RETENTION_DAYS,
  entryFileInfo,
  entryName,
  isLegacyJanuaryPair,
  judge,
  manifestCheck,
  manifestSetDigest,
  parseAcknowledged,
  parseArchiveName,
  parseEntryName,
  parseManifestName,
  readArchiveBucket,
  readLedger,
  renewalsDue,
  retentionFor,
  safeKey,
} from './lib/ledger-rules.mjs';
import { ARCHIVE_KEY_SCOPE, LEDGER_KEY_SCOPE, runWatcher, judgedScope } from './backup-ledger.mjs';
import { MAX_MANIFEST_BYTES, MAX_STORED_ARCHIVE_BYTES } from '../src/limits.ts';
import { PK_SCHEME, encodeHeader, parseArchiveHeader, parseRecipientsFile, recipientSetAt, sealArchive } from '../src/archiveFormat.ts';
import { HEAD_BYTES, PK_FORMAT, headerCheck, readEntryInfo } from './lib/ledger-rules.mjs';
import { readFileSync } from 'node:fs';
import { testRecipient } from './test-helpers/keys.mjs';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 28, 4, 17); // 2026-10-28 04:17 UTC
const N1 = 'a'.repeat(32);
const N2 = 'b'.repeat(32);
const N3 = 'c'.repeat(32);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const LIFECYCLE = {
  bucket: 'vaipakam-offchain-data-warm',
  rules: [
    { fileNamePrefix: 'archives/', daysFromUploadingToHiding: 20, daysFromHidingToDeleting: 9 },
    { fileNamePrefix: 'archives-monthly/', daysFromUploadingToHiding: 334, daysFromHidingToDeleting: 31 },
  ],
};

// ── Names ───────────────────────────────────────────────────────────────

test('archive and manifest names parse into their pair, and nothing else does', () => {
  const a = parseArchiveName(`archives-monthly/2026-01/${N1}.bin`);
  assert.equal(a.tier, 'monthly');
  assert.equal(a.period, '2026-01');
  assert.equal(a.manifestName, `manifests-monthly/2026-01/${N1}.json`);
  assert.equal(parseManifestName(a.manifestName).archiveName, `archives-monthly/2026-01/${N1}.bin`);
  assert.equal(parseArchiveName(`archives/2026-10-27/${N1}.bin`).tier, 'daily');
  assert.equal(parseArchiveName(`archives-yearly/2026/${N1}.bin`).tier, 'yearly');
  for (const bad of [
    `archives/2026-02-30/${N1}.bin`, // no such day
    `archives/2026-10-27/${N1.slice(1)}.bin`, // short nonce
    `archives/2026-10-27/${N1}.json`,
    `archives/2026-10-27/x/${N1}.bin`,
    `other/2026-10-27/${N1}.bin`,
  ]) {
    assert.equal(parseArchiveName(bad), null, bad);
  }
});

test('entry names round-trip, and a name the watcher never writes does not parse', () => {
  const name = entryName('daily', '2026-10-27', '4_zabc_f1');
  assert.equal(name, 'entries/daily/2026-10-27/4_zabc_f1.json');
  assert.deepEqual(parseEntryName(name), { tier: 'daily', period: '2026-10-27', fileId: '4_zabc_f1' });
  assert.equal(parseEntryName('entries/weekly/2026-10-27/x.json'), null);
  assert.equal(parseEntryName('entries/daily/2026-13-01/x.json'), null);
  assert.equal(parseEntryName('notes.txt'), null);
});

// ── Manifest check ──────────────────────────────────────────────────────

test('the manifest check compares the computed digest, never trusts the manifest', () => {
  const bytes = Buffer.from('ciphertext');
  const archive = { sha256: sha(bytes), length: bytes.length };
  const manifest = (a) => ({ bytes: Buffer.from(JSON.stringify({ archive: a })) });
  const good = { sha256: archive.sha256, byteLength: archive.length, encryption: 'AES-256-GCM' };
  assert.deepEqual(manifestCheck(archive, [manifest(good)]), { check: 'match', format: LEGACY_FORMAT, declared: good });
  assert.equal(manifestCheck(archive, [manifest({ ...good, sha256: sha('other') })]).check, 'sha-mismatch');
  assert.equal(manifestCheck(archive, [manifest({ ...good, byteLength: 3 })]).check, 'length-mismatch');
  assert.equal(manifestCheck(archive, []).check, 'no-manifest');
  assert.equal(manifestCheck(archive, [{ bytes: Buffer.from('{') }]).check, 'bad-manifest');
  assert.equal(manifestCheck(archive, [manifest({ sha256: archive.sha256 })]).check, 'bad-manifest');
  assert.equal(manifestCheck(archive, [manifest(good), manifest(good)]).check, 'ambiguous-manifest');
  assert.equal(manifestCheck(archive, [manifest({ ...good, encryption: 'other' })]).format, 'unknown');
});

// ── Ledger reading ──────────────────────────────────────────────────────

let seq = 0;
function entryVersion({ tier = 'daily', period = '2026-10-27', fileId = 'F1', uploaded = NOW - DAY, sha256 = sha('x'), nonce = N1, check = 'match', format = LEGACY_FORMAT, at = NOW - DAY + 3_600_000, retention } = {}) {
  return {
    action: 'upload',
    fileName: entryName(tier, period, fileId),
    fileId: `E${++seq}`,
    uploadTimestamp: at,
    fileInfo: { tier, period, nonce, sha256, length: '10', uploaded: String(uploaded), check, format, manifests: manifestSetDigest(['M1']) },
    fileRetention: retention ?? { isClientAuthorizedToRead: true, value: { mode: 'compliance', retainUntilTimestamp: retentionFor(tier, at) } },
  };
}

test('a clean entry is recorded under the archive file id', () => {
  const { recorded, tampered } = readLedger([entryVersion()]);
  assert.deepEqual(tampered, []);
  assert.equal(recorded.get('F1').sha256, sha('x'));
  assert.equal(recorded.get('F1').uploaded, NOW - DAY);
});

test('every way to add to the ledger is read as tampering, and the oldest version stays the record', () => {
  const first = entryVersion({ sha256: sha('genuine'), at: NOW - 2 * DAY });
  const second = { ...entryVersion({ sha256: sha('forged'), at: NOW - DAY }), fileName: first.fileName };
  const two = readLedger([second, first]);
  assert.match(two.tampered[0].why, /2 versions/);
  assert.equal(two.recorded.get('F1').sha256, sha('genuine'));

  const hidden = readLedger([first, { action: 'hide', fileName: first.fileName, fileId: 'H', uploadTimestamp: NOW }]);
  assert.match(hidden.tampered[0].why, /hide marker/);

  const governance = readLedger([entryVersion({ retention: { isClientAuthorizedToRead: true, value: { mode: 'governance', retainUntilTimestamp: NOW + 500 * DAY } } })]);
  assert.match(governance.tampered[0].why, /retention governance/);

  const short = readLedger([entryVersion({ retention: { isClientAuthorizedToRead: true, value: { mode: 'compliance', retainUntilTimestamp: NOW + 30 * DAY } } })]);
  assert.match(short.tampered[0].why, /retention compliance/);

  const foreign = readLedger([{ ...entryVersion(), fileName: 'entries/notes.txt' }]);
  assert.match(foreign.tampered[0].why, /never writes/);

  const badInfo = readLedger([{ ...entryVersion(), fileInfo: { tier: 'daily' } }]);
  assert.match(badInfo.tampered[0].why, /file info/);
});

test('a ledger key that cannot read retentions stops the run rather than passing it', () => {
  assert.throws(() => readLedger([entryVersion({ retention: { isClientAuthorizedToRead: false } })]), /readFileRetentions/);
});

// ── Judging ─────────────────────────────────────────────────────────────

function archive(tier, period, nonce, fileId, uploadTimestamp) {
  const spec = { daily: ['archives/', 'manifests/'], monthly: ['archives-monthly/', 'manifests-monthly/'], yearly: ['archives-yearly/', 'manifests-yearly/'] }[tier];
  return [
    { action: 'upload', fileName: `${spec[0]}${period}/${nonce}.bin`, fileId, uploadTimestamp },
    { action: 'upload', fileName: `${spec[1]}${period}/${nonce}.json`, fileId: `${fileId}m`, uploadTimestamp: uploadTimestamp + 1000 },
  ];
}

function rec(fileId, over = {}) {
  return { tier: 'daily', period: '2026-10-27', nonce: N1, sha256: sha(fileId), length: 10, uploaded: NOW - DAY, check: 'match', format: LEGACY_FORMAT, fileId, manifests: manifestSetDigest([`${fileId}m`]), retainUntil: NOW + 399 * DAY, ...over };
}

// The monthly the October cut wrote, present in every scene that is not about
// the monthly tier: without it the monthly tier is missing, as it should be.
const OCTOBER = archive('monthly', '2026-10', N3, 'M10', Date.UTC(2026, 9, 1, 3));

function scene({ archives = [], recorded = [], tampered = [], baseline = {}, monthly = [OCTOBER], ...rest } = {}) {
  const bucket = readArchiveBucket([...archives, ...monthly].flat());
  const ledger = { recorded: new Map(recorded.map((r) => [r.fileId, r])), tampered };
  return { result: judge({ now: NOW, ledger, bucket, lifecycle: LIFECYCLE, baseline, ...rest }), bucket, ledger };
}

const keysOf = (r) => r.problems.flatMap((p) => p.keys).sort();

test('a healthy daily tier with every archive recorded raises nothing', () => {
  const { result } = scene({ archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY)], recorded: [rec('A1')] });
  assert.deepEqual(keysOf(result), []);
});

test('missing: a daily outage is one lasting condition; a missing month is its own key', () => {
  const daily = scene({ archives: [archive('daily', '2026-10-20', N1, 'A1', NOW - 8 * DAY)] }).result;
  assert.deepEqual(keysOf(daily), ['missing:daily']);

  const monthly = scene({
    archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY)],
    monthly: [archive('monthly', '2026-08', N2, 'M8', NOW - 80 * DAY), OCTOBER],
  }).result;
  assert.deepEqual(keysOf(monthly), ['missing:monthly:2026-09']);
});

test('ambiguous: two archives in one period page, whoever recorded them', () => {
  const { result } = scene({ archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY), archive('daily', '2026-10-27', N2, 'A2', NOW - DAY)] });
  assert.deepEqual(keysOf(result), ['ambiguous:daily:2026-10-27']);
});

test('replay: equal bytes in another period page, except the legacy January pair', () => {
  const copied = scene({
    archives: [archive('daily', '2026-10-26', N1, 'A1', NOW - 2 * DAY), archive('daily', '2026-10-27', N2, 'A2', NOW - DAY)],
    recorded: [rec('A1', { period: '2026-10-26', uploaded: NOW - 2 * DAY, sha256: sha('same') }), rec('A2', { nonce: N2, sha256: sha('same') })],
  }).result;
  assert.deepEqual(keysOf(copied), ['replay:A2']);

  const jan = { tier: 'monthly', period: '2026-01', nonce: N1, format: LEGACY_FORMAT };
  const year = { tier: 'yearly', period: '2026', nonce: N1, format: LEGACY_FORMAT };
  assert.equal(isLegacyJanuaryPair(jan, year), true);
  assert.equal(isLegacyJanuaryPair(year, jan), true);
  assert.equal(isLegacyJanuaryPair({ ...jan, period: '2026-02' }, year), false);
  assert.equal(isLegacyJanuaryPair({ ...jan, nonce: N2 }, year), false);
  assert.equal(isLegacyJanuaryPair({ ...jan, format: 'unknown' }, year), false);
});

test('mismatch: a recorded archive whose bytes disagree with its manifest pages', () => {
  const { result } = scene({ archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY)], recorded: [rec('A1', { check: 'sha-mismatch' })] });
  assert.deepEqual(keysOf(result), ['mismatch:A1']);
});

test('deleted early: gone before its lifecycle pages; gone after does not; a yearly never ages out', () => {
  const live = archive('daily', '2026-10-27', N1, 'A1', NOW - DAY);
  const early = scene({ archives: [live], recorded: [rec('A1'), rec('G1', { period: '2026-10-23', uploaded: NOW - 5 * DAY })] }).result;
  assert.deepEqual(keysOf(early), ['deleted-early:G1']);
  const aged = scene({ archives: [live], recorded: [rec('A1'), rec('G2', { period: '2026-09-01', uploaded: NOW - 40 * DAY })] }).result;
  assert.deepEqual(keysOf(aged), []);
  const yearly = scene({ archives: [live], recorded: [rec('A1'), rec('Y1', { tier: 'yearly', period: '2024', uploaded: NOW - 700 * DAY })] }).result;
  assert.ok(keysOf(yearly).includes('deleted-early:Y1'));
});

test('deleted early counts the second lifecycle term from a supersession, which itself pages', () => {
  const live = archive('daily', '2026-10-27', N1, 'A1', NOW - DAY);
  const name = `archives/2026-10-17/${N2}.bin`;
  const overwrite = { action: 'upload', fileName: name, fileId: 'O1', uploadTimestamp: NOW - 10 * DAY };
  // Uploaded 11 days ago, superseded a day later, gone now: the lifecycle
  // deletes a superseded version 9 days after, so this is not early.
  const superseded = scene({ archives: [live, [overwrite]], recorded: [rec('A1'), rec('G1', { period: '2026-10-17', nonce: N2, uploaded: NOW - 11 * DAY })] }).result;
  assert.ok(!keysOf(superseded).includes('deleted-early:G1'), keysOf(superseded).join());
  // The same archive gone with no sign it was ever superseded is early.
  const plain = scene({ archives: [live], recorded: [rec('A1'), rec('G1', { period: '2026-10-17', nonce: N2, uploaded: NOW - 11 * DAY })] }).result;
  assert.ok(keysOf(plain).includes('deleted-early:G1'));
});

test('hidden early: a hide marker before the age rule pages; the lifecycle\'s own hide does not', () => {
  const name = `archives/2026-10-20/${N2}.bin`;
  const a = archive('daily', '2026-10-20', N2, 'A2', NOW - 8 * DAY);
  const hide = (t) => [{ action: 'hide', fileName: name, fileId: 'H1', uploadTimestamp: t }];
  const early = scene({ archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY), a, hide(NOW - 2 * DAY)] }).result;
  assert.ok(keysOf(early).includes('hidden-early:A2'), keysOf(early).join());
  const old = archive('daily', '2026-09-30', N3, 'A3', NOW - 28 * DAY);
  const aged = scene({ archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY), old, [{ action: 'hide', fileName: `archives/2026-09-30/${N3}.bin`, fileId: 'H2', uploadTimestamp: NOW - 7 * DAY }]] }).result;
  assert.ok(!keysOf(aged).some((k) => k.startsWith('hidden-early')), keysOf(aged).join());
});

test('a manifest re-check overrides the recorded verdict', () => {
  const { result } = scene({ archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY)], recorded: [rec('A1')], manifestRechecks: new Map([['A1', 'sha-mismatch']]) });
  assert.deepEqual(keysOf(result), ['mismatch:A1']);
  assert.match(result.problems[0].text, /manifest changed/);
});

test('renewal: a yearly entry still short of a year is due and, once overdue, pages', () => {
  const archives = [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY), archive('yearly', '2026', N2, 'Y1', NOW - 300 * DAY)];
  const yearly = rec('Y1', { tier: 'yearly', period: '2026', nonce: N2, uploaded: NOW - 300 * DAY, retainUntil: NOW + 100 * DAY });
  const { result, bucket, ledger } = scene({ archives, recorded: [rec('A1'), yearly], baseline: { yearly: '2026' } });
  assert.deepEqual(keysOf(result), ['renewal-failed:Y1']);
  assert.deepEqual(renewalsDue({ now: NOW, ledger, bucket }).map((r) => r.fileId), ['Y1']);

  const fresh = scene({ archives, recorded: [rec('A1'), { ...yearly, retainUntil: NOW + YEARLY_RETENTION_DAYS * DAY }], baseline: { yearly: '2026' } });
  assert.deepEqual(keysOf(fresh.result), []);
  assert.deepEqual(renewalsDue({ now: NOW, ledger: fresh.ledger, bucket: fresh.bucket }), []);

  const refused = scene({ archives, recorded: [rec('A1'), { ...yearly, retainUntil: NOW + 364.5 * DAY }], baseline: { yearly: '2026' }, renewalFailures: [{ fileId: 'Y1', period: '2026', error: 'b2 said no' }] });
  assert.deepEqual(keysOf(refused.result), ['renewal-failed:Y1']);
});

test('ledger tampering and an invalid baseline each page under their own key', () => {
  const { result } = scene({
    archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY)],
    recorded: [rec('A1')],
    tampered: [{ name: 'entries/daily/2026-10-27/A1.json', why: '2 versions' }],
    baselineErrors: { monthly: 'ARCHIVE_FIRST_MONTHLY="2026-13" is not a valid monthly period' },
  });
  assert.deepEqual(keysOf(result), ['baseline:monthly', 'ledger-tampered:entries/daily/2026-10-27/A1.json']);
});

test('an entry that does not describe the archive it names is tampering', () => {
  const live = archive('daily', '2026-10-27', N1, 'A1', NOW - DAY);
  for (const wrong of [{ period: '2026-10-26' }, { nonce: N2 }, { uploaded: NOW - 2 * DAY }]) {
    const { result } = scene({ archives: [live], recorded: [rec('A1', wrong)] });
    assert.ok(keysOf(result).some((k) => k.startsWith('ledger-tampered:')), JSON.stringify(wrong));
  }
});

test('a name planted in the ledger reaches the alert text narrowed', () => {
  const { result } = scene({
    archives: [archive('daily', '2026-10-27', N1, 'A1', NOW - DAY)],
    recorded: [rec('A1')],
    tampered: [{ name: 'entries/@someone [x](https://e.example)', why: 'a name the watcher never writes' }],
  });
  assert.ok(!/[@\[\]()]|:\/\//.test(result.problems[0].text), result.problems[0].text);
});

test('a key carries only the characters the alert issue can record', () => {
  assert.equal(safeKey('ledger-tampered:entries/x y,-->z'), 'ledger-tampered:entries/x?y?--?z');
  assert.deepEqual([...parseAcknowledged(' a , ,b')], ['a', 'b']);
});

// ── Key scope ───────────────────────────────────────────────────────────

test('a key with more authority than the job, or less, or a wider scope, is refused', () => {
  const ok = { capabilities: ['listFiles', 'readFiles'], buckets: [{ id: 'B', name: 'warm' }], namePrefix: null };
  assert.equal(requireScope(ok, { ...ARCHIVE_KEY_SCOPE, bucket: 'warm' }), 'B');
  assert.throws(() => requireScope({ ...ok, capabilities: [...ok.capabilities, 'deleteFiles'] }, { ...ARCHIVE_KEY_SCOPE, bucket: 'warm' }), /must not have: deleteFiles/);
  assert.throws(() => requireScope({ ...ok, capabilities: ['listFiles'] }, { ...ARCHIVE_KEY_SCOPE, bucket: 'warm' }), /missing required/);
  assert.throws(() => requireScope({ ...ok, buckets: null }, { ...ARCHIVE_KEY_SCOPE, bucket: 'warm' }), /not confined to one bucket \(it may reach every bucket/);
  assert.throws(() => requireScope({ ...ok, buckets: [] }, { ...ARCHIVE_KEY_SCOPE, bucket: 'warm' }), /confined to 0 buckets/);
  const two = { ...ok, buckets: [{ id: 'B', name: 'warm' }, { id: 'L', name: 'ledger' }] };
  assert.throws(() => requireScope(two, { ...ARCHIVE_KEY_SCOPE, bucket: 'warm' }), /confined to 2 buckets, not one/);
  assert.throws(() => requireScope(ok, { ...ARCHIVE_KEY_SCOPE, bucket: 'other' }), /scoped to warm/);
  assert.throws(() => requireScope({ ...ok, namePrefix: 'archives/' }, { ...ARCHIVE_KEY_SCOPE, bucket: 'warm' }), /name prefix/);
  const ledger = { ...ok, capabilities: [...LEDGER_KEY_SCOPE.required, 'bypassGovernance'] };
  assert.throws(() => requireScope(ledger, { ...LEDGER_KEY_SCOPE, bucket: 'warm' }), /bypassGovernance/);
});

test('a key made by the current B2 command line signs in on API version 4', async () => {
  const b2 = fakeB2({ now: NOW })
    .bucket('warm')
    .bucket('ledger', { lock: true })
    .key('one', { bucket: 'warm', capabilities: ['listFiles', 'readFiles'] })
    .key('two', { buckets: ['warm', 'ledger'], capabilities: ['listFiles'] })
    .key('master', { bucket: null, capabilities: ['listFiles', 'writeKeys'] });
  const one = await authorize('one', 'k', { fetchImpl: b2.fetch });
  assert.deepEqual(one.buckets, [{ id: 'bkt-warm', name: 'warm' }]);
  assert.equal(requireScope(one, { label: 't', bucket: 'warm', allowed: ['listFiles', 'readFiles'], required: ['listFiles'] }), 'bkt-warm');
  const two = await authorize('two', 'k', { fetchImpl: b2.fetch });
  assert.throws(() => requireScope(two, { label: 't', bucket: 'warm', allowed: ['listFiles'], required: [] }), /confined to 2 buckets/);
  const master = await authorize('master', 'k', { fetchImpl: b2.fetch });
  assert.equal(master.buckets, null);
  assert.equal(isMasterKey(master), true);
  assert.equal(isMasterKey(one), false);
  // The fake answers any other version the way B2 answers a version 3
  // sign-in with such a key, so a call that drifted off version 4 fails here.
  const v3 = await b2.fetch('https://api.backblazeb2.com/b2api/v3/b2_authorize_account', { headers: { Authorization: 'Basic eDp5' } });
  assert.equal(v3.status, 400);
});

test('a sign-in answer without the version 4 shape is refused, not read as unrestricted', async () => {
  const answer = (storageApi) => async () => new Response(JSON.stringify({ accountId: 'a', authorizationToken: 't', apiInfo: { storageApi } }), { status: 200 });
  const base = { apiUrl: 'https://api005.backblazeb2.com', downloadUrl: 'https://f005.backblazeb2.com' };
  await assert.rejects(authorize('k', 's', { fetchImpl: answer({ ...base, capabilities: ['listFiles'], bucketId: 'B', bucketName: 'warm' }) }), /without apiInfo.storageApi.allowed/);
  await assert.rejects(authorize('k', 's', { fetchImpl: answer({ ...base, allowed: { capabilities: ['listFiles'], buckets: { id: 'B' } } }) }), /not a list/);
});

test('an existing key is reused only at exactly the scope it would be made with', () => {
  const want = { bucketId: 'B', capabilities: ['listFiles', 'readFiles'] };
  assert.deepEqual(keyScopeDrift({ bucketIds: ['B'], capabilities: ['readFiles', 'listFiles'], namePrefix: null }, want), []);
  assert.match(keyScopeDrift({ bucketIds: null, capabilities: want.capabilities }, want)[0], /buckets all/);
  assert.match(keyScopeDrift({ bucketIds: ['B', 'L'], capabilities: want.capabilities }, want)[0], /\[B, L\]/);
  assert.match(keyScopeDrift({ bucketIds: ['B'], capabilities: ['listFiles'] }, want)[0], /capabilities/);
  assert.match(keyScopeDrift({ bucketIds: ['B'], capabilities: want.capabilities, namePrefix: 'x/' }, want)[0], /name prefix/);
});

test('only Backblaze hosts over https are called', () => {
  assert.equal(isBackblazeHost('https://api005.backblazeb2.com'), true);
  assert.equal(isBackblazeHost('https://f005.backblazeb2.com/file'), true);
  assert.equal(isBackblazeHost('https://pod-000-1005-03.backblaze.com/b2api/v4/b2_upload_file/x'), true);
  assert.equal(isBackblazeHost('https://evilbackblaze.com'), false);
  assert.equal(isBackblazeHost('https://pod.backblaze.com:8443'), false);
  assert.equal(isBackblazeHost('http://api005.backblazeb2.com'), false);
  assert.equal(isBackblazeHost('https://backblazeb2.com.evil.example'), false);
  assert.equal(isBackblazeHost('not a url'), false);
});

// ── Whole runs, against an in-memory B2 ─────────────────────────────────

const fakeB2 = (opts = {}) => makeFakeB2({ now: NOW, ...opts });

const ENV = {
  B2_ARCHIVE_READ_KEY_ID: 'reader',
  B2_ARCHIVE_READ_KEY: 'secret',
  B2_LEDGER_KEY_ID: 'ledger',
  B2_LEDGER_KEY: 'secret',
};

function world({ lock = true } = {}) {
  const b2 = fakeB2()
    .bucket('vaipakam-offchain-data-warm')
    .bucket('vaipakam-offchain-backup-ledger', { lock })
    .key('reader', { bucket: 'vaipakam-offchain-data-warm', capabilities: ['listBuckets', 'listFiles', 'readFiles'] })
    .key('ledger', { bucket: 'vaipakam-offchain-backup-ledger', capabilities: ['listFiles', 'readFiles', 'writeFiles', 'readFileRetentions', 'writeFileRetentions'] });
  // The October monthly cut, so only the tier a test is about can be missing.
  nightly(b2, 'monthly', '2026-10', 'f'.repeat(32), 'october', Date.UTC(2026, 9, 1, 3));
  return b2;
}

const dailyEntries = (b2) => b2.versions('vaipakam-offchain-backup-ledger').filter((v) => v.fileName.startsWith('entries/daily/'));

function nightly(b2, tier, period, nonce, body, at, { manifest = true, declared } = {}) {
  const [ap, mp] = { daily: ['archives/', 'manifests/'], monthly: ['archives-monthly/', 'manifests-monthly/'], yearly: ['archives-yearly/', 'manifests-yearly/'] }[tier];
  const fileId = b2.put('vaipakam-offchain-data-warm', `${ap}${period}/${nonce}.bin`, body, at);
  if (manifest) {
    const archiveFacts = declared ?? { sha256: sha(body), byteLength: Buffer.byteLength(body), encryption: 'AES-256-GCM' };
    b2.put('vaipakam-offchain-data-warm', `${mp}${period}/${nonce}.json`, JSON.stringify({ archive: archiveFacts }), at + 1000);
  }
  return fileId;
}

const noSleep = async () => {};
const run = (b2, over = {}) => runWatcher({ env: { ...ENV, ...over.env }, now: over.now ?? NOW, fetchImpl: b2.fetch, sleep: noSleep, dryRun: over.dryRun ?? false });

test('a run records every archive once, locked in compliance mode, and a second run writes nothing', async () => {
  const b2 = world();
  const id = nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  const first = await run(b2);
  assert.deepEqual(first.live, []);
  assert.equal(first.written.length, 2);

  const entries = dailyEntries(b2);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].fileName, `entries/daily/2026-10-27/${id}.json`);
  assert.equal(entries[0].fileRetention.mode, 'compliance');
  assert.equal(entries[0].fileRetention.retainUntilTimestamp, NOW + ENTRY_RETENTION_DAYS * DAY);
  assert.equal(entries[0].fileInfo.sha256, sha('night'));
  assert.equal(entries[0].fileInfo.check, 'match');
  const body = JSON.parse(Buffer.from(await (await b2.fetch(`https://f005.backblazeb2.com/b2api/v4/b2_download_file_by_id?fileId=${entries[0].fileId}`, { headers: { Authorization: 'ledger' } })).arrayBuffer()).toString());
  assert.equal(body.discovery, 'before-ledger');
  assert.equal(body.archive.sha256, sha('night'));

  const second = await run(b2);
  assert.deepEqual(second.live, []);
  assert.equal(second.written.length, 0);
  assert.equal(b2.versions('vaipakam-offchain-backup-ledger').length, 2);
});

test('the summary never names an archive', async () => {
  const b2 = world();
  nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  nightly(b2, 'daily', '2026-10-26', N2, 'night', NOW - 2 * DAY); // a replay, so problems print too
  const r = await run(b2);
  assert.ok(r.live.length > 0);
  const printed = r.summary + r.live.map((p) => p.text + p.keys.join(',')).join('');
  assert.ok(!printed.includes(N1) && !printed.includes(N2), printed);
});

test('a forged archive is caught: a second archive in a period, a copy in a new one, a mismatch', async () => {
  const b2 = world();
  nightly(b2, 'daily', '2026-10-26', N1, 'genuine-26', NOW - 2 * DAY);
  await run(b2);
  nightly(b2, 'daily', '2026-10-26', N2, 'forged-26', NOW - DAY);
  const copy = nightly(b2, 'daily', '2026-10-27', N3, 'genuine-26', NOW - DAY + 5000);
  const r = await run(b2);
  const keys = r.live.flatMap((p) => p.keys);
  assert.ok(keys.includes('ambiguous:daily:2026-10-26'), keys.join());
  assert.ok(keys.includes(`replay:${copy}`), keys.join());

  const b3 = world();
  const bad = nightly(b3, 'daily', '2026-10-27', N1, 'night', NOW - DAY, { declared: { sha256: sha('other'), byteLength: 5, encryption: 'AES-256-GCM' } });
  assert.deepEqual((await run(b3)).live.flatMap((p) => p.keys), [`mismatch:${bad}`]);
});

test('an archive deleted before its lifecycle is reported, from the ledger alone', async () => {
  const b2 = world();
  nightly(b2, 'daily', '2026-10-27', N1, 'night-27', NOW - DAY);
  const gone = nightly(b2, 'daily', '2026-10-25', N2, 'night-25', NOW - 3 * DAY);
  await run(b2);
  // The archive and its manifest both gone: the tier rule sees nothing
  // missing, because 10-27 still satisfies it; only the ledger knows.
  b2.remove('vaipakam-offchain-data-warm', (v) => v.fileName.includes('/2026-10-25/'));
  const keys = (await run(b2)).live.flatMap((p) => p.keys);
  assert.deepEqual(keys, [`deleted-early:${gone}`]);
});

test('an archive whose manifest has not landed waits, then is recorded as having none', async () => {
  const b2 = world();
  nightly(b2, 'daily', '2026-10-26', N1, 'night-26', NOW - 2 * DAY);
  const id = nightly(b2, 'daily', '2026-10-27', N2, 'night-27', NOW - 600_000, { manifest: false });
  const waiting = await run(b2);
  assert.deepEqual(waiting.live, []);
  assert.deepEqual(waiting.deferred.map((d) => d.fileId), [id]);
  const later = await run(b2, { now: NOW - 600_000 + MANIFEST_GRACE_MS + 1 });
  assert.deepEqual(later.live.flatMap((p) => p.keys), [`mismatch:${id}`]);
});

test('a manifest replaced after its archive was recorded is checked again', async () => {
  const b2 = world();
  const id = nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  assert.deepEqual((await run(b2)).live, []);
  // A write key replaces the manifest; the original is then lifecycle-deleted.
  const manifest = `manifests/2026-10-27/${N1}.json`;
  b2.remove('vaipakam-offchain-data-warm', (v) => v.fileName === manifest);
  b2.put('vaipakam-offchain-data-warm', manifest, JSON.stringify({ archive: { sha256: sha('other'), byteLength: 5, encryption: 'AES-256-GCM' } }));
  assert.deepEqual((await run(b2)).live.flatMap((p) => p.keys), [`mismatch:${id}`]);
  // A manifest that lands late, and agrees, raises nothing.
  const b3 = world();
  nightly(b3, 'daily', '2026-10-26', N2, 'night-26', NOW - 2 * DAY);
  const late = nightly(b3, 'daily', '2026-10-27', N1, 'night', NOW - 3 * MANIFEST_GRACE_MS, { manifest: false });
  assert.deepEqual((await run(b3)).live.flatMap((p) => p.keys), [`mismatch:${late}`]);
  b3.put('vaipakam-offchain-data-warm', manifest, JSON.stringify({ archive: { sha256: sha('night'), byteLength: 5, encryption: 'AES-256-GCM' } }));
  assert.deepEqual((await run(b3)).live, []);
});

test('a second version or a hide marker in the ledger pages as tampering', async () => {
  const b2 = world();
  const id = nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  await run(b2);
  b2.hide('vaipakam-offchain-backup-ledger', `entries/daily/2026-10-27/${id}.json`);
  const keys = (await run(b2)).live.flatMap((p) => p.keys);
  assert.deepEqual(keys, [`ledger-tampered:entries/daily/2026-10-27/${id}.json`]);
});

test('a yearly entry is lengthened while its archive exists', async () => {
  const b2 = world();
  const id = nightly(b2, 'yearly', '2026', N1, 'year', Date.UTC(2026, 0, 1, 3));
  nightly(b2, 'daily', '2026-10-27', N2, 'night', NOW - DAY);
  await run(b2, { env: { ARCHIVE_FIRST_YEARLY: '2026' } });
  const later = NOW + (YEARLY_RETENTION_DAYS - 300) * DAY; // under a year left
  nightly(b2, 'daily', new Date(later - DAY).toISOString().slice(0, 10), N3, 'later', later - DAY);
  nightly(b2, 'yearly', new Date(later).toISOString().slice(0, 4), N2, 'year-later', later - 30 * DAY);
  const r = await run(b2, { now: later, env: { ARCHIVE_FIRST_YEARLY: '2026' } });
  const entry = b2.versions('vaipakam-offchain-backup-ledger').find((v) => v.fileName.endsWith(`/${id}.json`));
  assert.equal(entry.fileRetention.retainUntilTimestamp, later + YEARLY_RETENTION_DAYS * DAY);
  assert.ok(!r.live.some((p) => p.keys.some((k) => k.startsWith('renewal-failed'))), JSON.stringify(r.live));
});

test('an acknowledged key stops paging; an unacknowledged one in the same run still pages', async () => {
  const b2 = world();
  nightly(b2, 'daily', '2026-10-26', N1, 'same', NOW - 2 * DAY);
  const copy = nightly(b2, 'daily', '2026-10-27', N2, 'same', NOW - DAY);
  assert.deepEqual((await run(b2)).live.flatMap((p) => p.keys), [`replay:${copy}`]);
  const r = await run(b2, { env: { BACKUP_ACKNOWLEDGED: `replay:${copy}` } });
  assert.deepEqual(r.live, []);
  assert.equal(r.quieted, 1);
});

test('a dry run judges what it would record and writes nothing', async () => {
  const b2 = world();
  nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  const r = await run(b2, { dryRun: true });
  assert.equal(r.written.length, 2);
  assert.deepEqual(r.live, []);
  assert.equal(b2.versions('vaipakam-offchain-backup-ledger').length, 0);
});

test('no verdict without the right keys and a locked ledger bucket', async () => {
  const b2 = world({ lock: false });
  nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  await assert.rejects(run(b2), /file lock is not enabled/);
  await assert.rejects(runWatcher({ env: {}, now: NOW, fetchImpl: b2.fetch }), /B2_ARCHIVE_READ_KEY_ID is not set/);
  const wide = world().key('ledger', { bucket: 'vaipakam-offchain-backup-ledger', capabilities: [...LEDGER_KEY_SCOPE.required, 'deleteFiles'] });
  await assert.rejects(run(wide), /must not have: deleteFiles/);
  await assert.rejects(run(world(), { env: { LEDGER_BUCKET: 'vaipakam-offchain-data-warm' } }), /scoped to vaipakam-offchain-backup-ledger/);
});

test('a manifest too large to be one is a bad manifest, and the run goes on', async () => {
  const b2 = world();
  const ok = nightly(b2, 'daily', '2026-10-26', N2, 'night-26', NOW - 2 * DAY);
  const id = nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY, { manifest: false });
  b2.put('vaipakam-offchain-data-warm', `manifests/2026-10-27/${N1}.json`, 'x'.repeat(MAX_MANIFEST_BYTES + 1), NOW - DAY + 1000);
  const r = await run(b2);
  assert.deepEqual(r.live.flatMap((p) => p.keys), [`mismatch:${id}`]);
  assert.match(r.live[0].text, /manifest cannot be read/);
  const entries = dailyEntries(b2);
  assert.deepEqual(entries.map((e) => e.fileName).sort(), [`entries/daily/2026-10-26/${ok}.json`, `entries/daily/2026-10-27/${id}.json`]);
  const entry = entries.find((e) => e.fileName.endsWith(`/${id}.json`));
  assert.equal(entry.fileInfo.check, 'bad-manifest');
  const body = JSON.parse(Buffer.from(await (await b2.fetch(`https://f005.backblazeb2.com/b2api/v4/b2_download_file_by_id?fileId=${entry.fileId}`, { headers: { Authorization: 'ledger' } })).arrayBuffer()).toString());
  assert.equal(body.manifest.versions[0].sha256, null);
  assert.match(body.manifest.versions[0].unread, /larger than/);
});

test('an archive larger than the nightly can write is recorded as such, never downloaded', async () => {
  const b2 = world();
  nightly(b2, 'daily', '2026-10-26', N2, 'night-26', NOW - 2 * DAY);
  const id = nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  b2.versions('vaipakam-offchain-data-warm').find((v) => v.fileId === id).contentLength = MAX_STORED_ARCHIVE_BYTES + 1;
  const r = await run(b2);
  assert.ok(!b2.downloads.includes(id));
  assert.deepEqual(r.live.flatMap((p) => p.keys), [`mismatch:${id}`]);
  assert.match(r.live[0].text, /larger than the nightly can write/);
  const entry = dailyEntries(b2).find((e) => e.fileName.endsWith(`/${id}.json`));
  assert.equal(entry.fileInfo.check, 'oversized');
  assert.equal(entry.fileInfo.sha256, NOT_DIGESTED);
  assert.equal(entry.fileInfo.length, String(MAX_STORED_ARCHIVE_BYTES + 1));
  // Read back by the next run as a valid entry, still paging, never as tampering.
  const again = await run(b2);
  assert.deepEqual(again.live.flatMap((p) => p.keys), [`mismatch:${id}`]);
  assert.equal(again.written.length, 0);
  // A not-digested entry is no reason to match another one as a replay.
  assert.ok(!again.live.some((p) => p.keys.some((k) => k.startsWith('replay:'))));
});

test('the condition keys reach the alert job bounded, stable, and changed by any key', () => {
  const few = ['b', 'a', 'a'];
  assert.equal(boundedKeys(few), 'a,b');
  const many = Array.from({ length: 400 }, (_, i) => `mismatch:4_zbkt_f${String(i).padStart(6, '0')}`);
  const out = boundedKeys(many);
  assert.ok(out.length <= 3000, String(out.length));
  assert.match(out, /,and-more:\d+:[0-9a-f]{16}$/);
  assert.equal(boundedKeys([...many].reverse()), out);
  const changed = boundedKeys([...many.slice(0, -1), 'mismatch:4_zbkt_fzzzzzz']);
  assert.notEqual(changed, out);
  const kept = out.split(',');
  const more = Number(kept.at(-1).split(':')[1]);
  assert.equal(kept.length - 1 + more, many.length);
});

test('a manifest name piled with versions is ambiguous, read from the listing alone, and still recorded', async () => {
  const b2 = world();
  nightly(b2, 'daily', '2026-10-26', N2, 'night-26', NOW - 2 * DAY);
  const id = nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  const piled = [];
  for (let i = 0; i < 200; i++) piled.push(b2.put('vaipakam-offchain-data-warm', `manifests/2026-10-27/${N1}.json`, '{}', NOW - DAY + 2000 + i));
  // The tier rule reads the period as holding more than one cut, too.
  const expected = ['ambiguous:daily:2026-10-27', `mismatch:${id}`];
  const r = await run(b2);
  assert.deepEqual(r.live.flatMap((p) => p.keys).sort(), expected);
  assert.ok(r.live.some((p) => /more than one version/.test(p.text)));
  assert.ok(!piled.some((m) => b2.downloads.includes(m)), 'a piled manifest version was downloaded');
  const entry = dailyEntries(b2).find((e) => e.fileName.endsWith(`/${id}.json`));
  assert.equal(entry.fileInfo.check, 'ambiguous-manifest');
  assert.match(entry.fileInfo.manifests, /^[0-9a-f]{64}$/);
  const body = JSON.parse(Buffer.from(await (await b2.fetch(`https://f005.backblazeb2.com/b2api/v4/b2_download_file_by_id?fileId=${entry.fileId}`, { headers: { Authorization: 'ledger' } })).arrayBuffer()).toString());
  assert.equal(body.manifest.versions.length, 201);
  // Unchanged set: no re-check, nothing new. One more version: re-checked, same verdict.
  assert.deepEqual((await run(b2)).live.flatMap((p) => p.keys).sort(), expected);
  b2.put('vaipakam-offchain-data-warm', `manifests/2026-10-27/${N1}.json`, '{}', NOW - 1000);
  assert.deepEqual((await run(b2)).live.flatMap((p) => p.keys).sort(), expected);
});

test('every file-info value is fixed in size, so the largest entry fits B2\'s 2,048 bytes', () => {
  const r = {
    tier: 'monthly',
    period: '2026-10',
    nonce: N1,
    sha256: sha('x'),
    length: Number.MAX_SAFE_INTEGER,
    uploadTimestamp: Number.MAX_SAFE_INTEGER,
    check: 'ambiguous-manifest',
    format: LEGACY_FORMAT,
    manifest: { versions: Array.from({ length: 10_000 }, (_, i) => ({ fileId: `4_z${'f'.repeat(80)}${i}` })) },
  };
  const info = entryFileInfo(r);
  const name = entryName('monthly', '2026-10', 'x'.repeat(200));
  const bytes = Buffer.byteLength(name) + Object.entries(info).reduce((n, [k, v]) => n + Buffer.byteLength(k) + Buffer.byteLength(v), 0);
  assert.ok(bytes < 1024, String(bytes));
  assert.deepEqual(entryFileInfo({ ...r, manifest: { versions: [] } }).manifests, '-');
});

test('a failed ledger upload is never repeated in the run: judged now, recorded by the next run', async () => {
  const uploadOf = (id) => (p, init) => p.startsWith('/upload/') && decodeURIComponent(init.headers['X-Bz-File-Name']).includes(id);
  const ledgerVersions = (b2) => b2.versions('vaipakam-offchain-backup-ledger');
  // A 500 that stored nothing: one POST only, the archive is still judged,
  // and the next run records it.
  const b2 = world();
  const id = nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  b2.faults.push({ match: uploadOf(id), status: 500 });
  const first = await run(b2);
  assert.deepEqual(first.live, []);
  assert.deepEqual(first.unwritten.map((u) => u.fileId), [id]);
  assert.ok(first.notes.some((n) => n.includes(id) && n.includes('left to the next')), first.notes.join('\n'));
  assert.ok(!ledgerVersions(b2).some((v) => v.fileName.endsWith(`/${id}.json`)));
  const second = await run(b2);
  assert.deepEqual(second.unwritten, []);
  assert.equal(ledgerVersions(b2).filter((v) => v.fileName.endsWith(`/${id}.json`)).length, 1);
  // A 500 that DID store: the run's own listing sees it landed, nothing is
  // left pending, and no later run uploads it again.
  const b3 = world();
  const landed = nightly(b3, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  b3.faults.push({ match: uploadOf(landed), status: 500, store: true });
  const r3 = await run(b3);
  assert.deepEqual(r3.live, []);
  assert.deepEqual(r3.unwritten, []);
  await run(b3);
  assert.equal(ledgerVersions(b3).filter((v) => v.fileName.endsWith(`/${landed}.json`)).length, 1);
  // An archive whose upload fails is judged all the same: a mismatch pages.
  const b4 = world();
  const bad = nightly(b4, 'daily', '2026-10-27', N1, 'night', NOW - DAY, { declared: { sha256: sha('other'), byteLength: 5, encryption: 'AES-256-GCM' } });
  b4.faults.push({ match: uploadOf(bad), status: 503 });
  assert.deepEqual((await run(b4)).live.flatMap((p) => p.keys), [`mismatch:${bad}`]);
  // Reads are retried: a listing and a download each fail once.
  const b5 = world();
  nightly(b5, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  b5.faults.push({ match: (p) => p.endsWith('/b2_list_file_versions'), status: 503 });
  b5.faults.push({ match: (p) => p.endsWith('/b2_download_file_by_id'), status: 500 });
  assert.deepEqual((await run(b5)).live, []);
  assert.equal(b5.faults.length, 0);
});

test('a refused upload stops the run; an archive that stays unrecorded for days pages', async () => {
  const uploadOf = (id) => (p, init) => p.startsWith('/upload/') && decodeURIComponent(init.headers['X-Bz-File-Name']).includes(id);
  const b2 = world();
  nightly(b2, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  b2.faults.push({ match: (p) => p.startsWith('/upload/'), status: 400 });
  await assert.rejects(run(b2), /upload of .* failed: 400/);
  // On the ledger's first run an old archive is only news; once the ledger
  // has been running for days, an archive it still cannot record pages.
  const b3 = world();
  nightly(b3, 'daily', '2026-10-24', N3, 'night-24', NOW - 4 * DAY);
  b3.now = NOW - 3 * DAY;
  await run(b3, { now: b3.now });
  const old = nightly(b3, 'daily', '2026-10-25', N2, 'night-25', NOW - 3 * DAY + 1000);
  b3.now = NOW - 3 * DAY + MANIFEST_GRACE_MS + 2000;
  b3.faults.push({ match: uploadOf(old), status: 503 });
  const fresh = await run(b3, { now: b3.now });
  assert.ok(!fresh.live.some((p) => p.keys.some((k) => k.startsWith('unrecorded:'))), JSON.stringify(fresh.live));
  b3.now = NOW;
  nightly(b3, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  b3.faults.push({ match: uploadOf(old), status: 503 });
  const r = await run(b3);
  assert.deepEqual(r.live.flatMap((p) => p.keys), [`unrecorded:${old}`]);
  // A network error is as indeterminate as a 5xx.
  const b4 = world();
  nightly(b4, 'daily', '2026-10-27', N1, 'night', NOW - DAY);
  const fetchImpl = async (url, init) => {
    if (new URL(url).pathname.startsWith('/upload/')) throw new TypeError('fetch failed');
    return b4.fetch(url, init);
  };
  const r4 = await runWatcher({ env: ENV, now: NOW, fetchImpl, sleep: noSleep });
  assert.equal(r4.unwritten.length, 2); // the October monthly and the daily
  assert.equal(b4.versions('vaipakam-offchain-backup-ledger').length, 0);
  // An empty ledger has no clock to age the failure by, so it pages at once,
  // and keeps paging on later runs while it stays empty.
  assert.deepEqual(r4.live.flatMap((p) => p.keys), ['ledger-not-started']);
  const later = await runWatcher({ env: ENV, now: NOW + 3 * DAY, fetchImpl, sleep: noSleep });
  assert.deepEqual(later.live.flatMap((p) => p.keys).filter((k) => !k.startsWith('missing:')), ['ledger-not-started']);
  // Once one entry lands, the ledger has its clock and the page clears.
  const healed = await run(b4);
  assert.ok(!healed.live.some((p) => p.keys.includes('ledger-not-started')), JSON.stringify(healed.live));
});

test('the nightly\'s PUT retries a transient B2 failure and gives up on a refusal', async () => {
  const { putObject, PUT_ATTEMPTS } = await import('../src/b2.ts');
  const cfg = { endpoint: 's3.us-west-004.backblazeb2.com', bucket: 'b', region: 'us-west-004', accessKeyId: 'k', secretAccessKey: 's' };
  const answers = (statuses) => {
    const seen = [];
    return {
      seen,
      fetchImpl: async (url, init) => {
        seen.push(init.headers['x-amz-date'] ?? init.headers['X-Amz-Date']);
        const status = statuses.shift() ?? 200;
        if (status === 'network') throw new TypeError('fetch failed');
        return new Response(status === 200 ? '' : 'oops', { status });
      },
    };
  };
  const sleep = async () => {};
  const body = new TextEncoder().encode('{}');
  const ok = answers([500, 'network', 200]);
  assert.equal((await putObject(cfg, 'manifests/x.json', body, 'application/json', { label: 'x', fetchImpl: ok.fetchImpl, sleep })).status, 200);
  assert.equal(ok.seen.length, 3);
  const refused = answers([403, 200]);
  await assert.rejects(putObject(cfg, 'k', body, 'application/json', { label: 'x', fetchImpl: refused.fetchImpl, sleep }), /failed: 403/);
  assert.equal(refused.seen.length, 1);
  const down = answers(Array(PUT_ATTEMPTS).fill(503));
  await assert.rejects(putObject(cfg, 'k', body, 'application/json', { label: 'daily 2026-12-09 manifest', fetchImpl: down.fetchImpl, sleep }), new RegExp(`after ${PUT_ATTEMPTS} attempts`));
});

test('a PUT failure names the tier and period, never the object, even when B2 echoes it', async () => {
  // The nonce is what keeps a leaked write key from overwriting an archive,
  // and this error reaches the ops channel and the logs (Codex #3152 r1).
  const { putObject } = await import('../src/b2.ts');
  const cfg = { endpoint: 's3.us-west-004.backblazeb2.com', bucket: 'b', region: 'us-west-004', accessKeyId: 'k', secretAccessKey: 's' };
  const nonce = 'f0'.repeat(16);
  const key = `manifests/2026-12-09/${nonce}.json`;
  const echo = (status, net = false) => async (url) => {
    if (net) throw new TypeError(`fetch failed for ${url}`);
    return new Response(`<Error><Key>${key}</Key><Resource>/b/${encodeURIComponent(key)}</Resource><Url>${url}</Url></Error>`, { status });
  };
  const body = new TextEncoder().encode('{}');
  const sleep = async () => {};
  for (const fetchImpl of [echo(403), echo(503), echo(0, true)]) {
    const err = await putObject(cfg, key, body, 'application/json', { label: 'daily 2026-12-09 manifest', fetchImpl, sleep }).then(
      () => assert.fail('the PUT succeeded'),
      (e) => e,
    );
    assert.match(err.message, /daily 2026-12-09 manifest/);
    assert.ok(!err.message.includes(nonce), err.message);
    assert.ok(!err.message.includes('manifests/'), err.message);
  }
});

// ── The public-key format (#1463) ───────────────────────────────────────

const RECIPIENTS = parseRecipientsFile(JSON.parse(readFileSync(new URL('../backup-recipients/recipients.json', import.meta.url), 'utf8')));
// After the committed set 1 took effect, so its archives are judged against it.
const NOV = Date.UTC(2026, 11, 10, 4, 17); // 2026-12-10 04:17 UTC
const STRANGER = testRecipient('stranger');

/** An archive the slice-2 nightly would write, sealed to the committed set unless told otherwise. */
async function sealedNightly(b2, tier, period, nonce, at, { set, createdAt = new Date(at - 60_000).toISOString(), encryption = PK_SCHEME } = {}) {
  const bytes = Buffer.from(
    await sealArchive({
      set: set ?? recipientSetAt(RECIPIENTS, at),
      plaintext: new TextEncoder().encode(JSON.stringify({ version: 1, createdAt })),
      tier,
      period,
      createdAt,
    }),
  );
  const [ap, mp] = { daily: ['archives/', 'manifests/'], monthly: ['archives-monthly/', 'manifests-monthly/'], yearly: ['archives-yearly/', 'manifests-yearly/'] }[tier];
  const fileId = b2.put('vaipakam-offchain-data-warm', `${ap}${period}/${nonce}.bin`, bytes, at);
  b2.put('vaipakam-offchain-data-warm', `${mp}${period}/${nonce}.json`, JSON.stringify({ archive: { sha256: sha(bytes), byteLength: bytes.length, encryption } }), at + 1000);
  return { fileId, bytes };
}

/**
 * A world in December: the November monthly in the old format, written before
 * slice 2, and the December monthly in the new one, the switch.
 */
async function novemberWorld() {
  const b2 = world();
  nightly(b2, 'monthly', '2026-11', 'd'.repeat(32), 'november', Date.UTC(2026, 10, 1, 3, 18));
  await sealedNightly(b2, 'monthly', '2026-12', 'e'.repeat(32), Date.UTC(2026, 11, 1, 3, 18));
  return b2;
}

const entryOf = (b2, fileId) => b2.versions('vaipakam-offchain-backup-ledger').find((v) => v.fileName.endsWith(`/${fileId}.json`));

test('the header check reads the format from the bytes and judges it against the set in force', async () => {
  const at = NOV - DAY;
  const createdAt = new Date(at - 60_000).toISOString();
  const seal = (over = {}) => sealArchive({ set: recipientSetAt(RECIPIENTS, at), plaintext: new Uint8Array(4), tier: 'daily', period: '2026-12-09', createdAt, ...over });
  const judgeBytes = (bytes, over = {}) =>
    headerCheck({ head: Buffer.from(bytes).subarray(0, HEAD_BYTES), length: bytes.length, tier: 'daily', period: '2026-12-09', uploadTimestamp: at, ...over }, RECIPIENTS);
  assert.deepEqual(judgeBytes(await seal()), { verdict: 'ok', reason: null });
  assert.equal(judgeBytes(Buffer.from('an old symmetric archive')).verdict, 'none');
  assert.equal(judgeBytes((await seal()).subarray(0, 40)).verdict, 'malformed');
  assert.equal(judgeBytes(await seal(), { period: '2026-12-08' }).verdict, 'wrong-period');
  assert.equal(judgeBytes(await seal({ set: { set: 1, effectiveFrom: '2026-11-04T00:00:00.000Z', recipients: [STRANGER.recipient] } })).verdict, 'wrong-recipients');
  // Before the first set took effect no archive in this format is expected.
  const early = Date.UTC(2026, 10, 2, 3, 18);
  const earlyBytes = await sealArchive({ set: RECIPIENTS.sets[0], plaintext: new Uint8Array(4), tier: 'daily', period: '2026-11-02', createdAt: new Date(early - 60_000).toISOString() });
  assert.equal(judgeBytes(earlyBytes, { period: '2026-11-02', uploadTimestamp: early }).verdict, 'wrong-recipients');
});

test('a manifest must declare the format its archive\'s bytes are in', () => {
  const archive = { sha256: sha('x'), length: 1 };
  const manifest = (encryption) => [{ bytes: Buffer.from(JSON.stringify({ archive: { sha256: archive.sha256, byteLength: 1, encryption } })) }];
  assert.deepEqual(manifestCheck({ ...archive, pk: true }, manifest(PK_SCHEME)).check, 'match');
  assert.equal(manifestCheck({ ...archive, pk: true }, manifest(PK_SCHEME)).format, PK_FORMAT);
  assert.equal(manifestCheck({ ...archive, pk: true }, manifest('AES-256-GCM')).check, 'format-mismatch');
  assert.equal(manifestCheck({ ...archive, pk: false }, manifest(PK_SCHEME)).check, 'format-mismatch');
  // The bytes decide the format even when there is no manifest to read.
  assert.equal(manifestCheck({ ...archive, pk: true }, []).format, PK_FORMAT);
});

test('an entry written before slice 2 carries no header verdict and still reads; an unknown verdict does not', () => {
  const old = entryVersion();
  assert.equal(readEntryInfo(old, parseEntryName(old.fileName)).header, '-');
  const odd = entryVersion();
  odd.fileInfo.header = 'trust-me';
  assert.equal(readEntryInfo(odd, parseEntryName(odd.fileName)), null);
});

test('a public-key archive to the set in force is recorded with its format and header, and pages nothing', async () => {
  const b2 = await novemberWorld();
  const { fileId } = await sealedNightly(b2, 'daily', '2026-12-09', N1, NOV - DAY);
  const r = await run(b2, { now: NOV });
  assert.deepEqual(r.live, []);
  const e = entryOf(b2, fileId);
  assert.equal(e.fileInfo.format, PK_FORMAT);
  assert.equal(e.fileInfo.header, 'ok');
  assert.equal(e.fileInfo.check, 'match');
  // The watcher keeps no more of an archive than its header bound.
  assert.ok(HEAD_BYTES < 20_000);
});

test('a public-key archive to other recipients is a mismatch', async () => {
  const b2 = await novemberWorld();
  const wrongKey = await sealedNightly(b2, 'daily', '2026-12-09', N1, NOV - DAY, { set: { set: 1, effectiveFrom: '2026-11-04T00:00:00.000Z', recipients: [STRANGER.recipient] } });
  const r = await run(b2, { now: NOV });
  const keys = r.live.flatMap((p) => p.keys);
  assert.ok(keys.includes(`header:${wrongKey.fileId}`), keys.join(','));
  assert.match(r.live.find((p) => p.keys.includes(`header:${wrongKey.fileId}`)).text, /recipient set in force/);
  assert.equal(entryOf(b2, wrongKey.fileId).fileInfo.header, 'wrong-recipients');
});

test('an archive whose header disagrees with its name is a mismatch', async () => {
  const b2 = await novemberWorld();
  // Sealed for 2026-11-08, uploaded under 2026-11-09.
  const at = NOV - DAY;
  const bytes = Buffer.from(await sealArchive({ set: recipientSetAt(RECIPIENTS, at), plaintext: new Uint8Array(4), tier: 'daily', period: '2026-12-08', createdAt: '2026-12-08T03:17:00.000Z' }));
  const fileId = b2.put('vaipakam-offchain-data-warm', `archives/2026-12-09/${N1}.bin`, bytes, at);
  b2.put('vaipakam-offchain-data-warm', `manifests/2026-12-09/${N1}.json`, JSON.stringify({ archive: { sha256: sha(bytes), byteLength: bytes.length, encryption: PK_SCHEME } }), at + 1000);
  const r = await run(b2, { now: NOV });
  assert.ok(r.live.some((p) => p.keys.includes(`header:${fileId}`)), JSON.stringify(r.live));
  assert.equal(entryOf(b2, fileId).fileInfo.header, 'wrong-period');
});

test('a header time that is the right shape but no real time pages, and the run judges everything else', async () => {
  // `2026-13-04T…` passes the shape check and made Date#toISOString throw,
  // which aborted the whole run: one upload by the write key would have
  // switched inspection off (Codex #3152 r1).
  const b2 = await novemberWorld();
  const at = NOV - DAY;
  const good = Buffer.from(await sealArchive({ set: recipientSetAt(RECIPIENTS, at), plaintext: new Uint8Array(4), tier: 'daily', period: '2026-12-09', createdAt: new Date(at - 60_000).toISOString() }));
  const parsed = parseArchiveHeader(good);
  const forged = Buffer.concat([
    Buffer.from(encodeHeader({ ...parsed.header, createdAt: '2026-13-09T03:17:00.000Z' })),
    good.subarray(parsed.bodyOffset),
  ]);
  const fileId = b2.put('vaipakam-offchain-data-warm', `archives/2026-12-09/${N1}.bin`, forged, at);
  b2.put('vaipakam-offchain-data-warm', `manifests/2026-12-09/${N1}.json`, JSON.stringify({ archive: { sha256: sha(forged), byteLength: forged.length, encryption: PK_SCHEME } }), at + 1000);
  const r = await run(b2, { now: NOV });
  assert.ok(r.live.some((p) => p.keys.includes(`header:${fileId}`)), JSON.stringify(r.live));
  assert.equal(entryOf(b2, fileId).fileInfo.header, 'malformed');
  // The December monthly was still recorded and judged alongside it.
  assert.ok(b2.versions('vaipakam-offchain-backup-ledger').some((v) => v.fileName.includes('monthly')));
});

test('the header check is total: a throw inside it is reported as malformed, never raised', () => {
  // A head that is not bytes at all makes the parser throw; the boundary
  // turns that into a verdict, which pages, instead of an aborted run.
  const r = headerCheck({ head: null, length: 0, tier: 'daily', period: '2026-12-09', uploadTimestamp: NOV }, RECIPIENTS);
  assert.equal(r.verdict, 'malformed');
  assert.match(r.reason, /threw/);
});

test('a manifest declaring the old format beside a public-key archive is a mismatch', async () => {
  const b2 = await novemberWorld();
  const { fileId } = await sealedNightly(b2, 'daily', '2026-12-09', N1, NOV - DAY, { encryption: 'AES-256-GCM' });
  const r = await run(b2, { now: NOV });
  assert.ok(r.live.some((p) => p.keys.includes(`mismatch:${fileId}`)), JSON.stringify(r.live));
});

test('an old-format archive after the switch pages; one before it does not', async () => {
  const b2 = await novemberWorld(); // the switch: the December monthly, on the 1st
  // November's last daily, before the switch, in the old format: fine.
  const before = nightly(b2, 'daily', '2026-11-30', N2, 'before', Date.UTC(2026, 10, 30, 3, 18));
  const after = nightly(b2, 'daily', '2026-12-09', N1, 'after', NOV - DAY);
  const r = await run(b2, { now: NOV });
  const keys = r.live.flatMap((p) => p.keys);
  assert.ok(keys.includes(`old-format:${after}`), keys.join(','));
  assert.ok(!keys.includes(`old-format:${before}`), keys.join(','));
});

test('two public-key archives with equal bytes are a replay, January pair or not', async () => {
  const b2 = await novemberWorld();
  const { bytes } = await sealedNightly(b2, 'monthly', '2027-01', N1, Date.UTC(2027, 0, 1, 3, 18));
  const copy = b2.put('vaipakam-offchain-data-warm', `archives-yearly/2027/${N1}.bin`, bytes, Date.UTC(2027, 0, 1, 3, 19));
  b2.put('vaipakam-offchain-data-warm', `manifests-yearly/2027/${N1}.json`, JSON.stringify({ archive: { sha256: sha(bytes), byteLength: bytes.length, encryption: PK_SCHEME } }), Date.UTC(2027, 0, 1, 3, 20));
  const r = await run(b2, { now: Date.UTC(2027, 0, 2, 4, 17) });
  assert.ok(r.live.some((p) => p.keys.includes(`replay:${copy}`)), JSON.stringify(r.live.map((p) => p.keys)));
});

test('a dry run judges nothing for the alert: it counts what it did not write as recorded', () => {
  assert.equal(judgedScope({ dryRun: true }), 'none');
  assert.equal(judgedScope({ dryRun: false }), 'all');
});
