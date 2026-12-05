(function exposeQuirkCalculations(root, factory) {
  const api = Object.freeze(factory());
  if (typeof module === "object" && module.exports) module.exports = api;
  root.MwoLabQuirkCalculations = api;
}(typeof globalThis === "object" ? globalThis : this, () => {
  "use strict";

  function finiteNumber(value, fallback = 0) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function normalizeQuirkName(value) {
    return String(value || "").trim().toLowerCase();
  }

  function quirkValues(quirks = []) {
    return quirks.reduce((values, quirk) => {
      const name = normalizeQuirkName(quirk?.name);
      if (!name) return values;
      values[name] = finiteNumber(values[name]) + finiteNumber(quirk?.value);
      return values;
    }, {});
  }

  function addQuirk(collector, quirk, source, details = {}) {
    const key = normalizeQuirkName(quirk?.name);
    if (!key) return;
    if (!collector.has(key)) {
      collector.set(key, {
        name: key,
        display_name: quirk.display_name || quirk.name,
        value: 0,
        sources: new Set(),
        contributions: [],
      });
    }
    const entry = collector.get(key);
    entry.value += finiteNumber(quirk.value);
    if (source) entry.sources.add(source);
    entry.contributions.push({
      name: key,
      display_name: quirk.display_name || quirk.name,
      value: finiteNumber(quirk.value),
      source,
      ...details,
    });
  }

  function quirkValueText(name, value) {
    const numeric = finiteNumber(value, null);
    if (numeric === null) return `${value}`;
    const normalizedName = normalizeQuirkName(name);
    if (normalizedName.endsWith("_multiplier")) {
      const percent = numeric * 100;
      return `${percent > 0 ? "+" : ""}${percent.toFixed(1).replace(/\.0$/, "")}%`;
    }
    if (normalizedName.endsWith("_additive")) {
      return `${numeric > 0 ? "+" : ""}${numeric}`;
    }
    return `${numeric > 0 ? "+" : ""}${numeric}`;
  }

  function quirkFilterMagnitude(name, value) {
    const numeric = finiteNumber(value, null);
    if (numeric === null) return null;
    const scale = normalizeQuirkName(name).endsWith("_multiplier") ? 100 : 1;
    return Math.abs(numeric * scale);
  }

  function meetsQuirkMinimum(name, value, minimum) {
    if (value === undefined) return false;
    if (minimum === null) return true;
    const magnitude = quirkFilterMagnitude(name, value);
    return magnitude !== null && magnitude >= minimum;
  }

  // Every group must match. Alternatives inside a group share an OR.
  function createOmnipodCombinationSearch(omnipods, componentOrder) {
    const byChassis = new Map();
    for (const pod of Object.values(omnipods)) {
      const chassis = pod.chassis.toLowerCase();
      if (!byChassis.has(chassis)) byChassis.set(chassis, new Map());
      const parts = byChassis.get(chassis);
      if (!parts.has(pod.component)) parts.set(pod.component, []);
      parts.get(pod.component).push(pod);
    }

    return function findPods(fixedCt, stockComponents, groups, baseTerms, podTerms) {
      const parts = byChassis.get(fixedCt.chassis.toLowerCase());
      if (!parts || groups.some((group) => !group.length)) return null;
      const conditions = groups.flat();
      const names = [...new Set(conditions.map((rule) => rule.name))];
      const indexes = new Map(names.map((name, i) => [name, i]));
      const numeric = new Set(conditions.filter((rule) => rule.minimum > 0).map((rule) => rule.name));
      const rules = groups.map((group) => group.map((rule) => ({ ...rule, index: indexes.get(rule.name) })));
      function matches(rule, value) {
        if (rule.direction) return value !== undefined && value * rule.direction >= rule.minimum;
        return meetsQuirkMinimum(rule.name, value, rule.minimum);
      }
      function selectedTerms(terms) {
        const found = [];
        for (const term of terms || []) {
          const name = normalizeQuirkName(term.name);
          if (indexes.has(name)) found.push([indexes.get(name), numeric.has(name) ? finiteNumber(term.value) : 0]);
        }
        return found;
      }
      function add(values, terms) {
        for (const [index, value] of terms) values[index] = (values[index] ?? 0) + value;
        return values;
      }
      const base = add(Array(names.length), selectedTerms(baseTerms));
      const slots = componentOrder.map((part) => (parts.get(part) || []).filter((pod) => (
        part !== "centre_torso" || pod.id === fixedCt.id
      )));
      if (slots.some((options) => !options.length)) return null;
      const stagesBySet = new Map();
      for (const options of slots) {
        for (const pod of options) {
          if (!pod.set || stagesBySet.has(pod.set)) continue;
          stagesBySet.set(pod.set, (pod.set_bonuses || []).map((stage) => ({
            count: stage.piece_count, terms: selectedTerms(stage.quirks),
          })).filter((stage) => stage.terms.length));
        }
      }
      const bonuses = new Map();
      const bounds = names.map(() => ({ last: 0, count: 0, magnitude: 0 }));
      function record(terms, depth) {
        for (const [index, value] of terms) {
          const bound = bounds[index];
          bound.last = Math.max(bound.last, depth);
          bound.count++;
          bound.magnitude = Math.max(bound.magnitude, Math.abs(value));
        }
      }
      for (const [set, stages] of stagesBySet) {
        if (!stages.length) continue;
        const possible = slots.filter((options) => options.some((pod) => pod.set === set)).length;
        const reachable = stages.filter((stage) => stage.count <= possible);
        if (reachable.length) bonuses.set(set, reachable);
        reachable.forEach((stage) => record(stage.terms, slots.length + 1));
      }
      const choices = slots.map((options, i) => {
        const distinct = new Map();
        const stockId = Number(stockComponents[componentOrder[i]]?.omnipod);
        for (const pod of options) {
          const set = bonuses.has(pod.set) ? pod.set : null;
          const terms = selectedTerms([...(pod.quirks || []), ...(podTerms?.(pod) || [])]);
          const key = JSON.stringify([set, terms]);
          const cost = Number(stockId !== pod.id);
          const previous = distinct.get(key);
          if (!previous) record(terms, i + 1);
          if (!previous || cost < previous.cost) distinct.set(key, { id: pod.id, cost, set, terms });
        }
        return [...distinct.values()].sort((a, b) => a.cost - b.cost);
      });
      function reachable(rule) {
        const { count, magnitude } = bounds[rule.index];
        if (!count) return matches(rule, base[rule.index]);
        // Repeated additions keep this an upper bound with the fitting's floating-point sums.
        let upper = Math.abs(base[rule.index] ?? 0);
        for (let i = 0; i < count; i++) upper += magnitude;
        return rule.direction ? upper >= rule.minimum : upper === Infinity || meetsQuirkMinimum(rule.name, upper, rule.minimum);
      }
      if (!rules.every((group) => group.some(reachable))) return null;
      const minCost = Array(slots.length + 1).fill(0);
      for (let i = slots.length - 1; i >= 0; i--) minCost[i] = choices[i][0].cost + minCost[i + 1];
      const counts = new Map();
      const path = [];
      let best = null;
      let bestCost = Infinity;
      function visit(depth, values, cost) {
        const slot = Math.min(depth, slots.length);
        const lowestCost = cost + minCost[slot];
        if (lowestCost >= bestCost) return;
        let complete = true;
        for (const group of rules) {
          if (group.some((rule) => bounds[rule.index].last <= depth && matches(rule, values[rule.index]))) continue;
          if (group.every((rule) => bounds[rule.index].last <= depth)) return;
          complete = false;
        }
        if (complete) {
          best = Object.fromEntries(componentOrder.map((part, i) => [part, i < slot ? path[i] : choices[i][0].id]));
          bestCost = lowestCost;
          return;
        }
        if (depth === slots.length) {
          const totals = values.slice();
          for (const [set, count] of counts) {
            for (const stage of bonuses.get(set)) if (count >= stage.count) add(totals, stage.terms);
          }
          visit(depth + 1, totals, cost);
          return;
        }
        for (const choice of choices[depth]) {
          const previous = counts.get(choice.set) || 0;
          if (choice.set) counts.set(choice.set, previous + 1);
          path[depth] = choice.id;
          visit(depth + 1, choice.terms.length ? add(values.slice(), choice.terms) : values, cost + choice.cost);
          if (previous) counts.set(choice.set, previous);
          else counts.delete(choice.set);
          if (bestCost === lowestCost) break;
        }
      }
      visit(0, base, 0);
      return best;
    };
  }

  function quirkAdd(values, prefix, suffix) {
    const normalizedPrefix = normalizeQuirkName(prefix);
    const normalizedSuffix = normalizeQuirkName(suffix);
    return finiteNumber(values?.[`${normalizedPrefix}_all_additive`])
      + finiteNumber(values?.[`${normalizedPrefix}_${normalizedSuffix}_additive`]);
  }

  function quirkMultiplier(values, names) {
    return 1 + names.reduce(
      (sum, name) => sum + finiteNumber(values?.[normalizeQuirkName(name)]),
      0,
    );
  }

  function matchingQuirkValue(quirks, name) {
    const expected = normalizeQuirkName(name);
    return quirks.reduce((sum, quirk) => (
      normalizeQuirkName(quirk?.name) === expected
        ? sum + finiteNumber(quirk?.value)
        : sum
    ), 0);
  }

  function quirkReduction(quirks, name) {
    return Math.max(0, -matchingQuirkValue(quirks, name));
  }

  function quirkIncrease(quirks, name) {
    return Math.max(0, matchingQuirkValue(quirks, name));
  }

  function quirkSignedValue(quirks, name) {
    return matchingQuirkValue(quirks, name);
  }

  function isHarmfulDurationOrSpreadQuirk(quirk) {
    if (!(finiteNumber(quirk?.value) > 0)) return false;
    const name = normalizeQuirkName(quirk?.name);
    if (name.endsWith("_spread_multiplier")) return true;
    return name.endsWith("_duration_multiplier") && !name.includes("narc");
  }

  function durabilitySkillFinalValue(value, multiplier) {
    const skillMultiplier = finiteNumber(multiplier);
    return skillMultiplier === 0
      ? value
      : Math.floor(value * (1 + skillMultiplier) + 1e-9);
  }

  return {
    finiteNumber,
    normalizeQuirkName,
    quirkValues,
    addQuirk,
    quirkValueText,
    quirkFilterMagnitude,
    meetsQuirkMinimum,
    createOmnipodCombinationSearch,
    quirkAdd,
    quirkMultiplier,
    quirkReduction,
    quirkIncrease,
    quirkSignedValue,
    isHarmfulDurationOrSpreadQuirk,
    durabilitySkillFinalValue,
  };
}));
