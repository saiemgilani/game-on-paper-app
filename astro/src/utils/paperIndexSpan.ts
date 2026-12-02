/**
 * How a season sits against the Deserved Win % (Paper Index) fit, as the producer labels it (`paper_index_span`, one
 * value per season; cfbfastR-cfb-data #138, meanings from its models/REGISTRY.md: `out_of_span` is neither fit nor
 * evaluated). The review gate (M-LUCK) asks that a season inside the training window read as in-sample. Shared by the
 * deserved-wins board and the week pages' "Where the numbers disagreed", so the two never word it differently. The
 * span is never inferred from the season here, and no note claims one span reads better than another.
 */
export function paperIndexSpanNote(span: string | null | undefined, season: number): [label: string, text: string] | undefined {
    switch (span) {
        case 'train': return ["In-sample season", `The Deserved Win % model was fit on ${season}'s games, so it has already seen these results.`];
        case 'holdout': return ["Holdout season", `The Deserved Win % model was not fit on ${season}'s games; it was tested on them. The expected-points model behind three of its eight inputs was trained on them, though.`];
        case 'out_of_span': return ["Untested season", `The Deserved Win % model was neither fit nor tested on ${season}'s games, so how well it reads them is unmeasured.`];
        default: return undefined;
    }
}
