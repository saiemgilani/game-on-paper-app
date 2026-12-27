"""The readers behind the private all-conference table (tools/build_cfb_all_conference.py), on every page layout, with made-up players."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[1] / "tools"))
import build_cfb_all_conference as build  # noqa: E402


def picks(rows):
    return [(build.spot_of(r["pos"]), build.clean_name(r["name"]), build.words(r["school"]), r["by"], r["tier"]) for r in rows]


def test_a_yearly_page_reads_each_selector_and_the_side_of_the_ball():
    page = """==Offensive selections==
===Tackles===
*'''[[Al Sample (American football)|Al Sample]]''', Ohio (Coaches-1; Media-2)<ref>x</ref>
==Defensive selections==
===Tackles===
*Bo Sample, Utah (AP-1, Coaches-HM)
===Linemen===
*Cy Sample, Utah (1st)
==References==
*A book, 2004 (AP-1)
"""
    assert picks(build.yearly(page)) == [
        ("T", "Al Sample", "Ohio", "Coaches", 1),
        ("T", "Al Sample", "Ohio", "Media", 2),
        ("DT", "Bo Sample", "Utah", "AP", 1),
        ("DL", "Cy Sample", "Utah", "", 1),
    ]


def test_an_article_table_follows_its_team_rows_and_its_row_spans():
    page = """==Awards==
===All-conference teams===
{| class="wikitable"
! Position !! Player !! Class !! Team
|-
| colspan="4" | '''First Team Offense'''
|-
! rowspan="2" | [[Running back|RB]]
| Al Sample (2) || Jr. || {{CollegePrimaryStyle|Ohio Bobcats}} Ohio
|-
| Bo Sample† || So. || Utah
|-
| colspan="4" | Second team specialists
|-
| [[Return specialist|RT]] || Cy Sample || Sr. || Utah
|}
'''Honorable mentions'''
*OHIO: OL Di Sample, Jr.
===All-Americans===
{| class="wikitable"
! Position !! Player !! Team
|-
| colspan="3" | First Team All-Americans
|-
| QB || Not Counted || Ohio
|}
"""
    assert picks(build.article(page)) == [("RB", "Al Sample", "Ohio", "", 1), ("RB", "Bo Sample", "Utah", "", 1), ("RS", "Cy Sample", "Utah", "", 2)]


def test_teams_side_by_side():
    page = """==All Conference teams==
{| class="wikitable"
!Pos.
!Name
!School
!Name
!School
|-
| colspan="3" | First Team || colspan="2" | Second Team
|-
|QB
|Al Sample
|Ohio
|Bo Sample
|Utah
|}
"""
    assert picks(build.article(page)) == [("QB", "Al Sample", "Ohio", "", 1), ("QB", "Bo Sample", "Utah", "", 2)]


def test_plain_lines_and_lists_in_one_cell():
    page = """==All-Conference teams==
2016 All-MAC First Team Offense<br>
Wide Receiver – [[Al Sample]], Ohio<br>
2016 All-MAC Third Team Defense<br>
Inside Linebacker – Bo Sample, Utah<br>
===Second Team===
:QB Cy Sample–Boise State
:SPEC Di Sample- Maryland
==Conference awards and honors==
{|
| colspan="2" | First Team
| colspan="2" | Second Team
|-
|
WR – Ed Sample†, JR, OHIO<br>
OT – Flo Sample, UTAH
| DL – Gil Sample, UTAH
| QB – Hal Sample, SO, OHIO
| LB – Ike Sample, UTAH
|}
"""
    assert picks(build.article(page)) == [
        ("WR", "Al Sample", "Ohio", "", 1),
        ("LB", "Bo Sample", "Utah", "", 3),
        ("QB", "Cy Sample", "Boise State", "", 2),
        ("ST", "Di Sample", "Maryland", "", 2),
        ("WR", "Ed Sample", "OHIO", "", 1),
        ("T", "Flo Sample", "UTAH", "", 1),
        ("DL", "Gil Sample", "UTAH", "", 1),
        ("QB", "Hal Sample", "OHIO", "", 2),
        ("LB", "Ike Sample", "UTAH", "", 2),
    ]


@pytest.mark.parametrize("line", ["Inside Linebacker – Bo Sample Toledo", "DL Al Sample Ohio"])
def test_a_pick_it_cannot_read_stops_the_build(line):
    with pytest.raises(ValueError, match="cannot read"):
        build.article(f"==All-Conference teams==\nFirst Team Defense<br>\n{line}<br>\n")


def test_a_spot_on_the_wrong_side_of_the_ball():
    assert [build.differs(*p) for p in (("T", "DT"), ("RS", "P"), ("P", "WR"), ("DL", "LB"), ("AP", "DB"), ("RS", "WR"), ("T", "-"), ("T", None))] == [
        True, True, True, False, False, False, False, False,
    ]  # fmt: skip
