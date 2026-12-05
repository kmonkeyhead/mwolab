"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const quirks = require("../public/quirk-calculations.js");

test("포드 조합은 부호 합산과 보유를 구분하고 같은 부위의 복수 SO8 후보도 검사한다", () => {
  const components = ["centre_torso", "left_arm", "right_arm", "head", "left_torso", "right_torso", "left_leg", "right_leg"];
  const term = (value) => ({ name: "Test_Additive", value });
  const set_bonuses = [{ piece_count: 8, quirks: [term(-4)] }];
  const pods = components.map((component, id) => ({
    id: id + 1, chassis: "test", set: "full", component, quirks: [], set_bonuses,
  }));
  pods[1].quirks = [term(3)];
  pods.push({ ...pods[1], id: 9, quirks: [term(7)] });
  const matches = (selection, base = []) => {
    const find = quirks.createOmnipodCombinationSearch(pods, components);
    const [name, minimum] = selection;
    return Boolean(find(pods[0], {}, [[{ name, minimum }]], base));
  };
  assert.equal(matches(["test_additive", 3]), true);
  assert.equal(matches(["test_additive", 4]), false);
  assert.equal(matches(["test_additive", 4], [term(1)]), true);
  // Both legal totals are zero once the differing contribution is removed.
  pods[1].quirks = pods.at(-1).quirks = [term(4)];
  assert.equal(matches(["test_additive", null]), true);
  assert.equal(matches(["test_additive", 0]), true);
  assert.equal(matches(["test_additive", 0.1]), false);
  assert.equal(matches(["absent_additive", 0]), false);
});

test("스톡 실패 후에는 8피스보다 적게 교체하는 해를 고른다", () => {
  const parts = ["centre_torso", "head", "left_arm", "right_arm", "left_torso", "right_torso", "left_leg", "right_leg"];
  const term = { name: "test_additive", value: 1 };
  const pods = parts.map((component, index) => ({
    id: index + 1, chassis: "test", component, set: "a", quirks: [],
    set_bonuses: [{ piece_count: 8, quirks: [term] }],
  }));
  // Stock has two off-set arms. One alternative gives the requested value by itself.
  const stock = Object.fromEntries(pods.map((pod) => [pod.component, { omnipod: pod.id }]));
  for (const index of [2, 3]) {
    const id = index + 10;
    pods.push({ ...pods[index], id, set: "b", set_bonuses: [] });
    stock[parts[index]].omnipod = id;
  }
  pods.push({ ...pods[2], id: 20, set: "c", quirks: [term], set_bonuses: [] });
  const find = quirks.createOmnipodCombinationSearch(pods, parts);
  const result = find(pods[0], stock, [[{ name: "test_additive", minimum: 1 }]], []);
  assert.equal(result.left_arm, 20);
  assert.equal(result.right_arm, stock.right_arm.omnipod);
  assert.equal(parts.filter((part) => stock[part].omnipod !== result[part]).length, 1);
});

test("쿼크 이름과 +수치 공용 계산", async (t) => {
  await t.test("쿼크 이름을 공백·대소문자와 무관하게 정규화한다", () => {
    assert.equal(quirks.normalizeQuirkName("  Energy_Heat_Multiplier  "), "energy_heat_multiplier");
  });

  await t.test("동일한 쿼크 이름의 수치를 대소문자와 무관하게 합산한다", () => {
    const values = quirks.quirkValues([
      { name: "ArmorResist_All_Additive", value: 2 },
      { name: "armorresist_all_additive", value: 3 },
    ]);
    assert.equal(values.armorresist_all_additive, 5);
  });

  await t.test("collector는 쿼크 값·출처·기여도를 하나의 항목으로 합친다", () => {
    const collector = new Map();
    quirks.addQuirk(collector, { name: "Heat", value: 2 }, "Variant");
    quirks.addQuirk(collector, { name: "heat", value: 3 }, "Omnipod", { component: "left_arm" });
    const result = collector.get("heat");
    assert.equal(result.value, 5);
    assert.deepEqual(Array.from(result.sources), ["Variant", "Omnipod"]);
    assert.equal(result.contributions.length, 2);
    assert.equal(result.contributions[1].component, "left_arm");
  });

  await t.test("multiplier와 additive 쿼크를 표시 문자열로 변환한다", () => {
    assert.equal(quirks.quirkValueText("energy_heat_multiplier", -0.125), "-12.5%");
    assert.equal(quirks.quirkValueText("armorresist_all_additive", 5), "+5");
  });

  await t.test("쿼크 필터 수치는 multiplier를 퍼센트로, additive를 원본 수치로 비교한다", () => {
    assert.equal(quirks.quirkFilterMagnitude("energy_heat_multiplier", -0.125), 12.5);
    assert.equal(quirks.quirkFilterMagnitude("energy_spread_multiplier", 0.2), 20);
    assert.equal(quirks.quirkFilterMagnitude("targetdecayduration_additive", 1.5), 1.5);
  });

  await t.test("전체와 부위별 additive 수치를 합산한다", () => {
    assert.equal(quirks.quirkAdd({
      armorresist_all_additive: 2,
      armorresist_ct_additive: 3,
    }, "ArmorResist", "CT"), 5);
  });

  await t.test("여러 multiplier 수치를 1에 더한다", () => {
    assert.equal(quirks.quirkMultiplier({
      mechtopspeed_multiplier: 0.1,
      masc_multiplier: 0.2,
    }, ["MechTopSpeed_Multiplier", "MASC_Multiplier"]), 1.3);
  });

  await t.test("감소·증가·부호 보존 수치를 각각 계산한다", () => {
    const values = [
      { name: "all_heat_multiplier", value: -0.1 },
      { name: "ALL_HEAT_MULTIPLIER", value: -0.05 },
      { name: "all_range_multiplier", value: 0.2 },
      { name: "all_duration_multiplier", value: 0.1 },
    ];
    assert.ok(Math.abs(quirks.quirkReduction(values, "all_heat_multiplier") - 0.15) < 1e-12);
    assert.equal(quirks.quirkIncrease(values, "all_range_multiplier"), 0.2);
    assert.equal(quirks.quirkSignedValue(values, "all_duration_multiplier"), 0.1);
  });

  await t.test("유해한 duration·spread 양수와 NARC 예외를 구분한다", () => {
    assert.equal(quirks.isHarmfulDurationOrSpreadQuirk({
      name: "energy_spread_multiplier",
      value: 0.1,
    }), true);
    assert.equal(quirks.isHarmfulDurationOrSpreadQuirk({
      name: "laser_duration_multiplier",
      value: 0.1,
    }), true);
    assert.equal(quirks.isHarmfulDurationOrSpreadQuirk({
      name: "narc_duration_multiplier",
      value: 0.1,
    }), false);
  });

  await t.test("내구 스킬 수치를 최종 합계에서 내림한다", () => {
    assert.equal(quirks.durabilitySkillFinalValue(101, 0.1), 111);
    assert.equal(quirks.durabilitySkillFinalValue(101, 0), 101);
  });
});
