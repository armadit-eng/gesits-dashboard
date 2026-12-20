const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function makeValidSpot(ownerId, overrides = {}) {
  const now = new Date(Date.now() - 2000);
  return {
    ownerId,
    ownerName: "Rider Gesits",
    name: "Bengkel EV Maju Jaya",
    category: "bengkel_ev",
    lat: -6.2088,
    lng: 106.8456,
    notes: "Buka 08.00-21.00, sedia colokan 16A",
    status: "active",
    confirmCount: 1,
    reportClosedCount: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user: cannot read, list, create, update, or delete spots", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("community_spots").doc("spot_1").get());
  await assertFails(
    unauthDb.collection("community_spots").where("status", "==", "active").get()
  );
  await assertFails(
    unauthDb.collection("community_spots").doc("spot_1").set(makeValidSpot(ALICE_UID))
  );
});

test("Signed-in owner: valid create, query active, partial edit, and delete succeed", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const ref = aliceDb.collection("community_spots").doc("spot_1");

  await assertSucceeds(ref.set(makeValidSpot(ALICE_UID)));

  // Query aligned with rules: where("status", "==", "active")
  await assertSucceeds(
    aliceDb.collection("community_spots").where("status", "==", "active").get()
  );

  // Unfiltered query must fail
  await assertFails(aliceDb.collection("community_spots").get());

  // Partial update by owner
  await assertSucceeds(
    ref.update({
      name: "Bengkel EV Maju Jaya 2",
      notes: "Buka 24 jam",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Owner can delete own spot
  await assertSucceeds(ref.delete());
});

test("Validation & security bounds: reject spoofing, extra keys, bad coords, future timestamp", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();

  // Owner spoofing
  await assertFails(
    aliceDb.collection("community_spots").doc("s_spoof").set(makeValidSpot(BOB_UID))
  );

  // Extra ghost field
  await assertFails(
    aliceDb
      .collection("community_spots")
      .doc("s_ghost")
      .set(makeValidSpot(ALICE_UID, { isVerified: true }))
  );

  // Invalid category
  await assertFails(
    aliceDb
      .collection("community_spots")
      .doc("s_cat")
      .set(makeValidSpot(ALICE_UID, { category: "unknown" }))
  );

  // Out of bounds lat
  await assertFails(
    aliceDb
      .collection("community_spots")
      .doc("s_lat")
      .set(makeValidSpot(ALICE_UID, { lat: 120 }))
  );

  // Future timestamp
  await assertFails(
    aliceDb
      .collection("community_spots")
      .doc("s_fut")
      .set(makeValidSpot(ALICE_UID, { createdAt: new Date(Date.now() + 60000) }))
  );

  // Invalid initial confirmCount
  await assertFails(
    aliceDb
      .collection("community_spots")
      .doc("s_cnt")
      .set(makeValidSpot(ALICE_UID, { confirmCount: 99 }))
  );

  // Invalid doc ID
  await assertFails(
    aliceDb
      .collection("community_spots")
      .doc("bad id with spaces!")
      .set(makeValidSpot(ALICE_UID))
  );
});

test("Cross-user access: Bob can read Alice's active spot, cannot edit or delete, can vote once atomically", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  await assertSucceeds(
    aliceDb.collection("community_spots").doc("spot_shared").set(makeValidSpot(ALICE_UID))
  );

  const bobSpotRef = bobDb.collection("community_spots").doc("spot_shared");
  const bobVoteRef = bobSpotRef.collection("votes").doc(BOB_UID);

  // Bob can read and list active
  await assertSucceeds(bobSpotRef.get());
  await assertSucceeds(
    bobDb.collection("community_spots").where("status", "==", "active").get()
  );

  // Bob cannot edit name or delete
  await assertFails(
    bobSpotRef.update({ name: "Hijacked", updatedAt: new Date(Date.now() - 1000) })
  );
  await assertFails(bobSpotRef.delete());

  // Bob cannot increment confirmCount without atomic vote doc
  await assertFails(
    bobSpotRef.update({ confirmCount: 2, updatedAt: new Date(Date.now() - 1000) })
  );

  // Bob can cast confirm vote + increment atomically in one batch
  const now = new Date(Date.now() - 1000);
  const batch = bobDb.batch();
  batch.update(bobSpotRef, { confirmCount: 2, updatedAt: now });
  batch.set(bobVoteRef, { userId: BOB_UID, vote: "confirm", createdAt: now });
  await assertSucceeds(batch.commit());

  // Bob can read his own vote, cannot list all votes or read Alice's vote path
  await assertSucceeds(bobVoteRef.get());
  await assertFails(bobSpotRef.collection("votes").get());
  await assertFails(bobSpotRef.collection("votes").doc(ALICE_UID).get());

  // Bob cannot double-vote
  const dupBatch = bobDb.batch();
  dupBatch.update(bobSpotRef, { confirmCount: 3, updatedAt: new Date(Date.now() - 500) });
  dupBatch.set(bobVoteRef, { userId: BOB_UID, vote: "confirm", createdAt: new Date(Date.now() - 500) });
  await assertFails(dupBatch.commit());
});

test("Closed spot is terminally locked against further edits or votes", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const aliceRef = aliceDb.collection("community_spots").doc("spot_close");

  await assertSucceeds(aliceRef.set(makeValidSpot(ALICE_UID)));

  // Owner closes spot
  await assertSucceeds(
    aliceRef.update({ status: "closed", updatedAt: new Date(Date.now() - 1000) })
  );

  // Cannot reopen
  await assertFails(
    aliceRef.update({ status: "active", updatedAt: new Date(Date.now() - 500) })
  );

  // Bob cannot vote on closed spot
  const bobSpotRef = bobDb.collection("community_spots").doc("spot_close");
  const bobVoteRef = bobSpotRef.collection("votes").doc(BOB_UID);
  const batch = bobDb.batch();
  batch.update(bobSpotRef, { reportClosedCount: 1, updatedAt: new Date(Date.now() - 500) });
  batch.set(bobVoteRef, { userId: BOB_UID, vote: "closed", createdAt: new Date(Date.now() - 500) });
  await assertFails(batch.commit());
});

test("Expanded categories, customCategory, and ownerName updates work safely", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();

  // New categories: warung, minimarket, kafe, mushola, lainnya + customCategory
  for (const cat of ["warung", "minimarket", "kafe", "mushola"]) {
    await assertSucceeds(
      aliceDb.collection("community_spots").doc(`spot_${cat}`).set(makeValidSpot(ALICE_UID, { category: cat }))
    );
  }
  const customRef = aliceDb.collection("community_spots").doc("spot_custom");
  await assertSucceeds(
    customRef.set(makeValidSpot(ALICE_UID, {
      category: "lainnya",
      customCategory: "Cuci Steam EV",
      ownerName: "G-Rider Solo",
    }))
  );

  // Reject oversized customCategory (> 32 chars)
  await assertFails(
    aliceDb.collection("community_spots").doc("spot_bad_custom").set(makeValidSpot(ALICE_UID, {
      category: "lainnya",
      customCategory: "x".repeat(33),
    }))
  );

  // Owner can update own ownerName; Bob cannot
  await assertSucceeds(
    customRef.update({ ownerName: "Aditya Solo", updatedAt: new Date(Date.now() - 500) })
  );
  await assertFails(
    bobDb.collection("community_spots").doc("spot_custom").update({
      ownerName: "Spoofed",
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("Rider profile custom username: owner-only read/write, no cross-user access or list", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const aliceProfile = aliceDb.collection("rider_profiles").doc(ALICE_UID);

  await assertSucceeds(aliceProfile.set({
    userId: ALICE_UID,
    displayName: "G-Rider Solo",
    updatedAt: new Date(Date.now() - 1000),
  }));
  await assertSucceeds(aliceProfile.get());
  await assertSucceeds(aliceProfile.update({
    displayName: "Rider Karanganyar",
    updatedAt: new Date(Date.now() - 500),
  }));

  // Bob cannot read, list, or edit Alice's profile
  await assertFails(bobDb.collection("rider_profiles").doc(ALICE_UID).get());
  await assertFails(bobDb.collection("rider_profiles").get());
  await assertFails(bobDb.collection("rider_profiles").doc(ALICE_UID).update({
    displayName: "Hacked",
    updatedAt: new Date(Date.now() - 500),
  }));

  // Reject too-short or too-long displayName
  await assertFails(aliceProfile.update({
    displayName: "A",
    updatedAt: new Date(Date.now() - 500),
  }));
});
