# Study protocol draft: does the Code-XR scene help developers understand a project?

**Status: draft for discussion with the thesis tutor (12 Dec 2026).** The research questions, hypotheses, tasks and sample size below are proposals. They are Adrián's and his tutor's to decide; the tool (experiment mode, epic #1024) supports the design described here and can be reconfigured through the protocol file without code changes.

## 1. Research questions

- **RQ1 (efficiency).** Do developers answer program-comprehension questions about an unfamiliar project faster when they can use the Code-XR scene than when they work with the editor alone?
- **RQ2 (effectiveness).** Are their answers more often correct?
- **RQ3 (reliance on the agent).** Do they need fewer questions to an AI coding agent when the scene is available?
- **RQ4 (experience).** How do perceived workload (NASA-TLX) and usability (SUS) differ between the two conditions, and which do participants prefer?

## 2. Draft hypotheses

| | Null hypothesis (H0) | Measure |
|---|---|---|
| H1 | Active time per task does not differ between `xr` and `baseline`. | `active_ms` in `tasks.csv` |
| H2 | Task correctness does not differ. | `score` (0-1; F1 for list answers) |
| H3 | The number of prompts to the agent does not differ. | `agent_prompts` |
| H4 | Raw TLX and SUS do not differ. | `tlx_raw`, `sus` in `blocks.csv` |

Prior work suggests effects will depend on the kind of task: code cities helped on overview questions and were slower on precise look-ups (Wettel et al. 2011); VR was faster but not more accurate in BabiaXR studies (Moreno-Lumbreras et al. 2021, 2023, 2024). Task type (overview vs look-up) is therefore worth recording as a covariate.

## 3. Design

- **Within-subjects crossover**, two conditions × two matched task sets:
  - `xr`: editor + Code-XR scene (and, optionally, the headset).
  - `baseline`: editor only; the Code-XR analysis commands are refused and any attempt is logged as a violation.
  - The AI agent is available in both conditions (it can be switched off per condition in the protocol).
- **Counterbalancing.** Condition order follows a Williams balanced Latin square (for two conditions, AB/BA); task-set order follows a cyclic Latin square; crossed, they give four groups:

  | Group | Block 1 | Block 2 |
  |---|---|---|
  | G1 | xr / A | baseline / B |
  | G2 | xr / B | baseline / A |
  | G3 | baseline / A | xr / B |
  | G4 | baseline / B | xr / A |

  The tool proposes the least-used group for each new participant; the researcher can override it.
- Task order inside a block is fixed or shuffled with a seed derived from the participant id (protocol `taskOrder`).
- A between-subjects design (one condition per participant) is also supported, for comparison with Wettel et al. and Moreno-Lumbreras et al. 2021.

**Why within-subjects:** samples in this field are small (20-40), and each participant is their own control. The costs are learning and carry-over effects, which is why the analysis must model period and sequence (Vegas, Apa & Juristo 2016), and why the two task sets must be matched in difficulty.

## 4. Tasks

- Each task has a prompt, an answer type (`choice`, `number`, `text`, `list`, `open`), a time limit, an optional confidence question (1-5) and a **ground truth taken from the analysis itself**, not written by hand.
- The example protocol in the tool uses the `codexr-demo-lab` project, with four tasks per set (most functions, files over a complexity threshold, the hub module, counts per language…). Those tasks exist to test the tool; the real study needs a larger unfamiliar project (JetUML, as in the BabiaXR studies, is a candidate) and tasks agreed with the tutor.
- Matched sets: each task in set A has a twin in set B of the same kind (overview / look-up / count / relationship). A pilot with 2-3 people should check that the two sets take similar time.

## 5. Measures (all recorded locally by the tool)

| Level | Measure |
|---|---|
| Task | correctness and score against the ground truth; duration, active time (pauses excluded), paused time; confidence; number and length of agent prompts (never their text); agent turns; scene opens and time the scene was visible; XR entries; files opened; test runs; condition violations |
| Block | raw NASA-TLX (6 subscales, 0-100); SUS (10 items, 0-100) |
| Session | preferred condition and an optional comment; host and version; group; completion |
| Agent process (optional) | the Agent Flow session open at export time: per step, per turn and per session process metrics (time to first write, permission waits, idle time, test runs and results, sub-agents, MCP calls), no prompt text; see [../agent-flow/process-metrics.md](../agent-flow/process-metrics.md) |

Questionnaires: SUS is free to use with acknowledgement of Brooke (1996); NASA-TLX is free to use, modify and translate (Hart & Staveland 1988). The Spanish SUS wording in the tool is a working translation: a validated Spanish version should replace it before the study. SSQ (simulator sickness) and IPQ (presence) are **not** embedded because their licences could not be verified; if the headset is used, add SSQ on paper after confirming its terms.

## 6. Procedure (about 60 minutes per participant)

1. Information sheet and consent, on paper and on screen (the tool records nothing until every statement is ticked).
2. Background questionnaire (experience, prior VR use), on paper or a separate form, linked only by participant id.
3. Training: 5-10 minutes with both conditions on a different project.
4. Block 1: instructions, tasks, then NASA-TLX and SUS.
5. Short break.
6. Block 2: the same with the other condition and task set.
7. Preference question; debriefing.

The researcher exports the data with *Export data* (one folder with CSV, JSON, a codebook and a descriptive summary).

## 7. Analysis plan

- Descriptives per condition (the export's `summary.md`).
- **Linear mixed models**: `active_ms ~ condition + period + task_set + (1 | participant) + (1 | task)`, with `sequence` added to check carry-over; log-transform time if skewed. Logistic mixed model for correctness (or beta for F1 scores). Poisson / negative binomial for agent prompts.
- TLX and SUS: paired Wilcoxon signed-rank (one value per participant and condition), with effect sizes (Cliff's δ or rank-biserial r).
- Report effect sizes with confidence intervals, not only p-values; correct for multiple tests (Holm) across H1-H4.
- Sample size: 24 participants (6 per group) as a starting point, in line with prior BabiaXR studies; a power analysis should follow the pilot.

## 8. Threats to validity

- **Internal:** learning and fatigue (counterbalancing, matched sets, break), carry-over from XR to baseline (period/sequence in the model), experimenter effect (scripted instructions), the novelty of XR (training session).
- **Construct:** whether the tasks represent real comprehension work; correctness against an automated ground truth may miss partially right answers (`open` answers are scored by hand).
- **External:** students vs professionals; one project; the agent's behaviour changes between model versions (record the model used).
- **Conclusion:** small samples; check model assumptions.

## 9. Ethics and data protection

- Participant ids (`P07`) instead of names. Pseudonymised data is still personal data under the GDPR (Recital 26): keep any key table apart from the data, or do not keep one.
- Data stays on the researcher's machine; the tool sends nothing over the network. Agent prompt text and file contents are never stored.
- Participants can withdraw at any time from the screen (the session file is deleted at once) and later by quoting their id.
- Consent to take part in research is distinct from GDPR consent; the information sheet must cover the Art. 13 items (controller, purpose, legal basis, retention, rights, complaint to the AEPD).
- **Open:** whether this master's-thesis study needs review by the UPM *Comité de Ética de Actividades de I+D+i*, and which consent template UPM requires. Ask the tutor.

## 10. Open decisions

1. Final research questions and hypotheses.
2. Study project and the real tasks (and their difficulty matching).
3. Sample size, population and recruitment.
4. Condition `xr` on a monitor, on a headset, or both (a third condition needs a 3×3 Williams square, which the tool already computes).
5. Whether the agent is allowed in both conditions, neither, or as a third factor.
6. Ethics review and the consent text (the example text in the tool is a placeholder).
7. A validated Spanish SUS; whether to add SSQ.

## References

- Brooke, J. (1996). SUS: a "quick and dirty" usability scale. In *Usability Evaluation in Industry*, 189-194.
- Hart, S. G., & Staveland, L. E. (1988). Development of NASA-TLX. In *Human Mental Workload*, 139-183.
- Ko, A. J., LaToza, T. D., & Burnett, M. M. (2015). A practical guide to controlled experiments of software engineering tools with human participants. *EMSE* 20(1), 110-141.
- Merino, L., Bergel, A., & Nierstrasz, O. (2018). Overcoming issues of 3D software visualization through immersive augmented reality. VISSOFT 2018.
- Moreno-Lumbreras, D., Minelli, R., Villaverde, A., González-Barahona, J. M., & Lanza, M. (2021). CodeCity: On-screen or in virtual reality? VISSOFT 2021.
- Moreno-Lumbreras, D., et al. (2023). CodeCity: A comparison of on-screen and virtual reality. *IST* 153, 107064.
- Moreno-Lumbreras, D., Robles, G., Izquierdo-Cortázar, D., & González-Barahona, J. M. (2024). Software development metrics: to VR or not to VR. *EMSE* 29, 42.
- Vegas, S., Apa, C., & Juristo, N. (2016). Crossover designs in software engineering experiments: benefits and perils. *IEEE TSE* 42(2), 120-135.
- Wettel, R., Lanza, M., & Robbes, R. (2011). Software systems as cities: a controlled experiment. ICSE 2011.
- Williams, E. J. (1949). Experimental designs balanced for the estimation of residual effects of treatments. *Aust. J. Sci. Res.* 2(2), 149-168.
- Wohlin, C., et al. (2024). *Experimentation in Software Engineering*, 2nd ed. Springer.

Full notes on each source: `literature-brief.md` in the project's evidence folder.
