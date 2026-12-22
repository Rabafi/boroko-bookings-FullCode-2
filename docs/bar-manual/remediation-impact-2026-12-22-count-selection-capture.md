# Bar manual impact, count selection capture

S47 shows the reviewer-only evidence expansion for a fictional counted item.
The isolated rendered test checks that evidence and reasons are absent before
counting and remain absent from the blind count sheet. No command is submitted.
The capture is a candidate pending guide layout and approval. Approved PDFs,
their manifest and package qualification remain unchanged.

Reproduce with an installed Chromium in
`BAR_LOCAL_CHROMIUM_EXECUTABLE_PATH`, setting `BAR_COUNT_SELECTION_CAPTURE` to
the raw S47 path and `BAR_COUNT_SELECTION_ANNOTATED` to the annotated S47 path,
then running `node --test tests/bar-local/count-selection-evidence-rendered.test.mjs`.
