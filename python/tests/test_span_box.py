import polars as pl

import span_box


def frame():
    return pl.DataFrame(
        {
            "period": [1, 2, 3, 4, 5],
            "start.adj_TimeSecsRem": [3000.0, 2000.0, 1200.0, 400.0, 0.0],
        }
    )


def rows(expr):
    return frame().filter(expr)["period"].to_list()


def test_named_spans():
    assert rows(span_box.parse_span("q3")[1]) == [3]
    assert rows(span_box.parse_span("H1")[1]) == [1, 2]
    assert rows(span_box.parse_span("ot")[1]) == [5]


def test_clock_span_buckets_and_regulation_only():
    key, expr = span_box.parse_span("1807-393")
    assert key == "1800-390"
    assert rows(expr) == [3, 4]  # 1200 and 400 in [390,1800]; OT excluded; 2000 above


def test_invalid_spans():
    for bad in (None, "", "banana", "900-1800", "42"):
        assert span_box.parse_span(bad) is None


def test_spanned_box_falls_back_when_empty_or_invalid():
    class G:
        plays_json = frame()

        def create_box_score(self, df):
            return {"n": df.height}

    g = G()
    assert span_box.spanned_box(g, "q2") == ({"n": 1}, "q2")
    assert span_box.spanned_box(g, "nope") == (None, None)
    g.plays_json = frame().filter(pl.col("period") > 90)
    assert span_box.spanned_box(g, "q2") == (None, None)


def test_all_span_boxes_only_played_windows():
    class G:
        plays_json = frame()

        def create_box_score(self, df):
            return {"n": df.height, "periods": sorted(df["period"].to_list())}

    boxes = span_box.all_span_boxes(G())
    # every standard window has plays in the fixture (one play per period + OT)
    assert sorted(boxes) == ["h1", "h2", "ot", "q1", "q2", "q3", "q4"]
    assert boxes["h1"] == {"n": 2, "periods": [1, 2]}
    assert boxes["ot"] == {"n": 1, "periods": [5]}
    # matches the singular path window-for-window
    assert boxes["q3"] == span_box.spanned_box(G(), "q3")[0]


def test_all_span_boxes_omits_empty_windows_and_missing_plays():
    class G:
        plays_json = frame().filter(pl.col("period") <= 2)

        def create_box_score(self, df):
            return {"n": df.height}

    boxes = span_box.all_span_boxes(G())
    assert sorted(boxes) == ["h1", "q1", "q2"]  # no h2/q3/q4/ot in a half-played game

    class NoPlays:
        plays_json = None

    assert span_box.all_span_boxes(NoPlays()) == {}


def test_windows_read_plays_frame_not_the_mutated_list():
    # production shape: sdv-py converts plays_json to a LIST at the end of
    # run_processing (and app.py mutates it); the retained plays_frame
    # (sdv-py #464) is the only re-aggregable source
    class G:
        plays_frame = frame()
        plays_json = [{"mutated": True}]  # what app.py leaves behind

        def create_box_score(self, df):
            return {"n": df.height}

    assert span_box.spanned_box(G(), "q2") == ({"n": 1}, "q2")
    boxes = span_box.all_span_boxes(G())
    assert boxes["h2"] == {"n": 2}

    class ListOnly:
        plays_json = [{"mutated": True}]  # old sdv-py: no frame retained

    assert span_box.spanned_box(ListOnly(), "q2") == (None, None)
    assert span_box.all_span_boxes(ListOnly()) == {}


def test_all_span_boxes_survives_one_bad_window():
    # a window whose aggregation raises is skipped; the rest still compute
    class G:
        plays_frame = frame()

        def create_box_score(self, df):
            if df["period"].to_list() == [2]:  # q2's slice
                raise ValueError("boom")
            return {"n": df.height}

    boxes = span_box.all_span_boxes(G())
    assert "q2" not in boxes
    assert boxes["q1"] == {"n": 1} and boxes["h2"] == {"n": 2}


def test_frameless_features_reports_span_boxes_only_when_span_box_skips_them():
    import football_pipeline

    class Framed:
        plays_frame = frame()

    class ListPlays:  # what a real processor leaves: plays_json as dicts
        plays_frame = None
        plays_json = frame().to_dicts()

    class FramePlays:  # plays_json still a frame: span_box's fallback renders boxes
        plays_frame = None
        plays_json = frame()

        def create_box_score(self, df):
            return {"n": df.height}

    assert football_pipeline.frameless_features(Framed()) == []
    assert football_pipeline.frameless_features(ListPlays()) == [
        "drive summary",
        "situational stats",
        "span boxes",
        "paper index",
    ]
    assert "span boxes" not in football_pipeline.frameless_features(FramePlays())
    assert span_box.all_span_boxes(FramePlays())  # and it really did render them


def test_game_drives_counts_a_live_current_drive_once():
    # live ESPN summaries repeat drives.current inside drives.previous (401872931)
    import football_pipeline

    d1, d2, d3 = {"id": "1"}, {"id": "2"}, {"id": "3", "description": "7 plays, 68 yards, 4:23"}
    live = {"drives": {"previous": [d1, d2, d3], "current": dict(d3)}}
    assert [d["id"] for d in football_pipeline.game_drives(live)] == ["1", "2", "3"]
    # current not yet in previous: appended once, in order
    assert [d["id"] for d in football_pipeline.game_drives({"drives": {"previous": [d1, d2], "current": d3}})] == ["1", "2", "3"]
    assert football_pipeline.game_drives({"drives": {"previous": [d1], "current": None}}) == [d1]
    assert football_pipeline.game_drives({}) == []
