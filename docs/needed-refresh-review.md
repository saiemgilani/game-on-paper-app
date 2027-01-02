# Reviewing a college player refresh

Use a new output path for each proposed Most Needed rebuild. Keep the current copy while checking the candidate. This branch contains only the offline review step. It has no scheduler, data access or publish action.

1. After the possession recount, retain its completed season and cutoff. Confirm that the player inputs and aliases use the same season and that the input run comes from that recount. Obtain the expected team list independently of the candidate. Use the teams expected to have at least one positive displayed loss.
2. Build the candidate away from the current copy. Supply the previous JSON, candidate JSON and a separate recount receipt to the review command from the Python directory.

    ```sh
    python tools/review_needed_refresh.py previous.json candidate.json receipt.json
    ```

    A synthetic receipt for a single team looks like this.

    ```json
    {"season":2030,"through":"2030-02-02","team_ids":[4],"recount_complete":true}
    ```

3. A nonzero exit holds the previous copy. An unchanged result needs no replacement. A review result requires checking the season cutoff, input provenance, team coverage and ranking changes before any approval. Recounts can correct rankings even on the same day. The check cannot independently attest to a receipt or validate model inputs.
4. For an eventual in-season run, trigger once after a successful recount and alias refresh. Serialize by season, compare with the current copy again before replacement, and record the source revision, cutoff and review result privately. Hold if the source revision has changed, if a full cycle passes without a completed recount, or if review fails. Keep the last approved revision for rollback. The other team summaries need their own source checks.
