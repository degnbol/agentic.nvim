import Type, { type Static, type TString } from "typebox";

/** A plan id: a kebab-case slug, the file name of the plan without `.yaml`. */
export const PLAN_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Returns the JSON Schema `pattern` that allows at most `n` words. A word is
 * a run of characters other than white space. White space outside `space`
 * fails the pattern.
 *
 * @param n The word limit, at least 1.
 * @param space A regex character class of the white space allowed between and
 *              around words. It must be a subset of `\s`.
 */
function wordPattern(n: number, space: string): string {
  return `^${space}*(\\S+${space}+){0,${n - 1}}\\S*${space}*$`;
}

// Limits count words, not characters: a model estimates the word count of its output much better.
// `patternErrorMessage` is the message yaml-language-server shows when the pattern fails.
const Words = (n: number): TString =>
  Type.String({ pattern: wordPattern(n, "\\s"), patternErrorMessage: `Must have at most ${n} words`, description: `At most ${n} words.` });
const OneLine = (n: number): TString =>
  Type.String({
    pattern: wordPattern(n, "[^\\S\\n]"),
    patternErrorMessage: `Must be one line of at most ${n} words`,
    description: `One line of at most ${n} words.`,
  });
/** A path field: `<path>` relative to a repo root, `<repo>:<path>`, or `~/<path>`. */
const Path = Type.String({ minLength: 1 });
/** The regex of a list item id: safe as a JSON pointer segment. */
const ITEM_ID = "[A-Za-z0-9_.-]{1,32}";
/** The regex of a plan target: `<id>`, or `<repo>:<id>`. */
const TARGET = "([^\\s:/]+:)?[a-z0-9]+(-[a-z0-9]+)*";
const ItemId = Type.String({ pattern: `^${ITEM_ID}$` });
/** A need of a change: an item id of the plan, or `<target>/<item id>` for a change of another plan. */
const Need = Type.String({ pattern: `^(${TARGET}/)?${ITEM_ID}$` });

export const ChangeKind = Type.Enum(["add", "remove", "modify", "move"]);

export const Change = Type.Object(
  {
    id: ItemId,
    kind: Type.Optional(ChangeKind),
    what: Type.Optional(Words(40)),
    path: Type.Optional(Path),
    symbol: Type.Optional(Type.String({ minLength: 1 })),
    signature: Type.Optional(Type.String({ minLength: 1 })),
    to: Type.Optional(Path),
    needs: Type.Optional(
      Type.Array(Need, {
        uniqueItems: true,
        description:
          "What this change waits on: the id of a change or decision of this plan, or [<repo>:]<plan>/<id> for a change of another plan. A change of this plan orders the changes; an open decision blocks; a change of another plan blocks until it is done.",
      }),
    ),
  },
  { additionalProperties: false },
);

/** An option of a decision: its pros and cons while the decision is open, why it was not chosen once settled. */
export const Alternative = Type.Object(
  { id: ItemId, option: Words(40), reason: Type.Optional(Words(40)) },
  { additionalProperties: false },
);

/** A decision: settled when `what` is set, open otherwise. An open decision states its `issue`. */
export const Decision = Type.Object(
  {
    id: ItemId,
    what: Type.Optional(Words(40)),
    issue: Type.Optional(Words(50)),
    reason: Type.Optional(Words(50)),
    provenance: Type.Optional(
      Type.Enum(["user", "user_approved", "inferred_from_user", "inferred_from_research", "agent"]),
    ),
    alternatives: Type.Optional(Type.Array(Alternative)),
    changes: Type.Optional(Type.Array(Change)),
  },
  { additionalProperties: false },
);

export const RelationType = Type.Enum(["after", "affected_by", "conflicts", "superseded_by", "only_with", "discovered_from"]);

/** A relation target: `<id>`, or `<repo>:<id>`. */
const Target = Type.String({ pattern: `^${TARGET}$` });

export const Relation = Type.Object(
  { id: ItemId, type: RelationType, plan: Target, reason: Type.Optional(Words(50)) },
  { additionalProperties: false },
);

const Text = (n: number) => Type.Object({ id: ItemId, text: Words(n) }, { additionalProperties: false });

export const Outcome = Type.Object({ id: ItemId, behaviour: Words(40), test: Type.Optional(Path) }, { additionalProperties: false });
export const NonGoal = Text(40);

export const Plan = Type.Object(
  {
    title: OneLine(12),
    summary: OneLine(24),
    kind: Type.Optional(Type.Enum(["bug", "feature", "refactor", "performance", "audit"])),
    priority: Type.Optional(Type.Enum([1, 2, 3])),
    motivation: Type.Optional(Words(80)),
    evidence: Type.Optional(
      Type.Enum(["observed", "hypothetical"], {
        description:
          "observed: the need was seen: a reproduced failure, a measurement, a user's report, or cited code that lacks the capability. hypothetical: the need is inferred or wished for; requires priority 3.",
      }),
    ),
    background: Type.Optional(Words(200)),
    decisions: Type.Optional(Type.Array(Decision)),
    outcome: Type.Optional(Type.Array(Outcome)),
    non_goals: Type.Optional(Type.Array(NonGoal)),
    relations: Type.Optional(Type.Array(Relation)),
    review: Type.Optional(
      Type.Object(
        { date: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), hash: Type.String({ pattern: "^[0-9a-f]{64}$" }) },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

/** The fields of a plan that hold one value. */
export const SCALARS = ["title", "summary", "kind", "priority", "motivation", "evidence", "background"] as const;

/** New values for scalar fields. `null` removes an optional field. */
export const Fields = Type.Partial(
  Type.Object(Object.fromEntries(SCALARS.map((field) => [field, Type.Union([Plan.properties[field], Type.Null()])])), { additionalProperties: false }),
);
export type Fields = { [Field in (typeof SCALARS)[number]]?: Plan[Field] | null };

/**
 * The items of each list as a write takes them: without `id`, which the write
 * assigns, and a decision without its `changes` and `alternatives`, which
 * are lists of their own.
 */
export const ITEMS = {
  decisions: Type.Omit(Decision, ["id", "changes", "alternatives"]),
  changes: Type.Omit(Change, ["id"]),
  alternatives: Type.Omit(Alternative, ["id"]),
  outcome: Type.Omit(Outcome, ["id"]),
  non_goals: Type.Omit(NonGoal, ["id"]),
  relations: Type.Omit(Relation, ["id"]),
};
export type ListName = keyof typeof ITEMS;

export type Plan = Static<typeof Plan>;
export type Decision = Static<typeof Decision>;
export type Change = Static<typeof Change>;
export type Relation = Static<typeof Relation>;
export type RelationType = Static<typeof RelationType>;
