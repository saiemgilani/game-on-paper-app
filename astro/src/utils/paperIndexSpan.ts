/**
 * How a season sits against the Deserved Win % (Paper Index) fit, as the producer labels it (`paper_index_span`, one
 * value per season; cfbfastR-cfb-data #138, meanings from its models/REGISTRY.md). The review gate (M-LUCK) asks that a
 * season inside the training window read as in-sample. Shared by the deserved-wins board and the week pages' "Where the
 * numbers disagreed", so the two never word it differently. The span is never inferred from the season here.
 *
 * `out_of_span` is a season neither fit nor held out for testing. It is not unmeasured: the M-LUCK review measured
 * 2004-2015, and six of those seasons score above the 0.09 Brier bar the fit was held to (REGISTRY "paper_index"; still
 * six at the 2026-12-14 refit on the rev 23 pbp: 2005-2007, 2009, 2011 and 2013, 0.096-0.100), so
 * its note says to read such a season with caution rather than claiming nothing is known. A season without a span says
 * so instead of printing nothing.
 *
 * The NFL has its own fit (sdv-py analytics/paper_index.py: train 2016-2021, holdout 2022-2025). Its holdout is less
 * clean than the college one (its field-position curve was fit on 2016-2025 too), and nothing outside its window was
 * ever evaluated (nfl-data README), so its notes say that instead of the college measurements.
 */
export function paperIndexSpanNote(span: string | null | undefined, season: number, league: string = 'cfb'): [label: string, text: string] {
    const nfl = league === 'nfl';
    switch (span) {
        case 'train': return ["In-sample season", `The Deserved Win % model was fit on ${season}'s games, so it has already seen these results.`];
        case 'holdout': return ["Holdout season", nfl
            ? `The Deserved Win % model was not fit on ${season}'s games; it was tested on them. The expected-points model behind three of its eight inputs, and its field-position curve, were trained on seasons that include them, though.`
            : `The Deserved Win % model was not fit on ${season}'s games; it was tested on them. The expected-points model behind three of its eight inputs was trained on them, though.`];
        case 'out_of_span': return ["Outside the fit window", nfl
            ? `The Deserved Win % model was neither fit nor tested on ${season}'s games, and how well it reads seasons outside its window has not been measured, so read these numbers with extra caution.`
            : `The Deserved Win % model was neither fit nor tested on ${season}'s games. Outside its window its accuracy varies, and on several seasons before 2016 it falls short of the bar the fit was held to, so read these numbers with extra caution.`];
        case null: case undefined: case '': return ["Fit window not published", `The data does not say whether the Deserved Win % model was fit on ${season}'s games.`];
        default: return ["Fit window", `The data labels ${season} "${span}", a fit window this page does not describe yet.`];
    }
}
