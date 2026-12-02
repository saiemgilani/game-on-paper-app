/**
 * How a season sits against the Deserved Win % (Paper Index) fit, as the producer labels it (`paper_index_span`, one
 * value per season; cfbfastR-cfb-data #138, meanings from its models/REGISTRY.md). The review gate (M-LUCK) asks that a
 * season inside the training window read as in-sample. Shared by the deserved-wins board and the week pages' "Where the
 * numbers disagreed", so the two never word it differently. The span is never inferred from the season here.
 *
 * `out_of_span` is a season neither fit nor held out for testing. It is not unmeasured: the M-LUCK review measured
 * 2004-2015, and six of those seasons score above the 0.09 Brier bar the fit was held to (REGISTRY "paper_index"), so
 * its note says to read such a season with caution rather than claiming nothing is known. A season without a span says
 * so instead of printing nothing.
 */
export function paperIndexSpanNote(span: string | null | undefined, season: number): [label: string, text: string] {
    switch (span) {
        case 'train': return ["In-sample season", `The Deserved Win % model was fit on ${season}'s games, so it has already seen these results.`];
        case 'holdout': return ["Holdout season", `The Deserved Win % model was not fit on ${season}'s games; it was tested on them. The expected-points model behind three of its eight inputs was trained on them, though.`];
        case 'out_of_span': return ["Outside the fit window", `The Deserved Win % model was neither fit nor tested on ${season}'s games. Outside its window its accuracy varies, and on several seasons before 2016 it falls short of the bar the fit was held to, so read these numbers with extra caution.`];
        case null: case undefined: case '': return ["Fit window not published", `The data does not say whether the Deserved Win % model was fit on ${season}'s games.`];
        default: return ["Fit window", `The data labels ${season} "${span}", a fit window this page does not describe yet.`];
    }
}
