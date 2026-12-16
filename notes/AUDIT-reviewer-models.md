# Audit: which reviewers to use for a review
Status: draft
Priority: P2
Depends: FEAT-cross-lab-review.md (phase 2 only)

Input to part 6 of `TRACK-token-usage.md`. Review subagents use about 10% of
the Claude limits, and plan-reviewer 3–5% (`/usage`, 2026-11-13). A LiteLLM
model through opencode uses none.

The audit compares the three review options of `FEAT-cross-lab-review.md`
§ Three review options: 1. Opus; 2. two LiteLLM; 3. Opus and LiteLLM.

## Relevant files
- User subagents `code-reviewer.md`, `plan-reviewer.md`
- opencode config `opencode.json` (models)
- Transcripts: `~/.claude/projects/*/` (subagent reviews and what followed)
- `lua/agentic/review/` (from `FEAT-cross-lab-review.md`)
- Docs: https://code.claude.com/docs/en/sub-agents

## Background
"Good enough" has two parts:
- **Recall**: the reviewer finds the defects that Opus finds.
- **Noise**: the main Claude session checks each finding, and that work
  counts toward the limit. False findings move usage back into the main
  session.

Phase 1 needs no agentic.nvim plumbing and runs before the build of
`FEAT-cross-lab-review.md`. It tells whether the LiteLLM models find real
defects at all, and so whether the build is worth it. Phase 2 runs options
2 and 3 through the built `review` module, so it measures the code in use,
not a copy of its prompts.

## Changes

### Scoring
For each run, match each defect to the ground truth: hit, false, or new. A
"new" defect is valid but not in the ground truth. The user judges the
"new" defects once per defect, not once per run. Record recall, the number
of false defects, the Claude tokens and the LiteLLM tokens the reviewers
used, and the wall time until the main agent has all findings. Suggestions
are not true or false: count them, and the user rates each once as useful
or not. A factual claim labelled a suggestion counts as a defect.

### Phase 1: single reviewers
1. **Test set.** From transcripts, pick 10 code reviews and 5 plan reviews
   whose findings the main session applied. Take the input of each (the
   commit range or the plan file at that time) from git. The ground truth is
   the applied findings. Store it as one TSV per case:
   `id, file, line, summary`. Record the size of each input (diff lines and
   files, or plan lines), and pick cases of different sizes.
2. **Equal access.** Make the reviewer prompts and skills available to
   opencode as agents, so each candidate gets the same instructions and the
   same read access. If opencode cannot load a skill, inline that skill's
   text for every candidate, Opus included.
3. **Runs.** Run each case with Opus 5.5 at the default effort (baseline)
   and at `low` and `medium`, Sonnet 5.5, and the opencode models
   `kimi-k3`, `glm-5.3` and `wandb-deepseek-v4-pro-0813`, headless:
   `opencode run -m litellm/<model> --agent <reviewer> "<task>"`. Use a
   checkout at the case's commit.
4. **Check.** One table with a row per candidate and a column per score,
   split by input size. The user decides from it whether to build
   `FEAT-cross-lab-review.md`.

### Phase 2: options 2 and 3, after the build
5. **Runs.** In a headless nvim with the plugin, one chat session per case
   in the case's checkout. Call
   `require("agentic.review").request(<SessionManager.id>, <task>, <count>, on_done)`;
   `on_done` gets the report, `findings` and `answers`.
   - Option 2: `count = 2`, with each pair of opencode models from
     different labs as `Config.review.reviewers`. Score the report, and
     also, from `findings` and `answers`:
     - the union of the two reviews before the attack, to measure what the
       attack removes.
     - real defects (by the ground truth) marked `refuted`, to measure
       whether the attacker's own review or the adversarial framing biases
       it.
   - Option 3: `count = 1` with each opencode model. Score the union of its
     report and each Opus run of step 3.
6. **Result.** The step 4 table with a row per pair and union added. A
   candidate passes with recall at least 80% of the baseline's and at most
   1 false defect per review.

## Expected outcome
For each input size, the option that gives the most recall for its Claude
usage, the models for options 2 and 3, and the Opus effort for options 1
and 3.

## Non-goals
- The delegation plumbing (part 6 of `TRACK-token-usage.md`).
- Reviewers other than code-reviewer and plan-reviewer.
