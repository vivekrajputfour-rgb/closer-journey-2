from closerqa.filenames import parse_filename, normalise_phone, closer_name_from_owner


def test_number_formats():
    p = parse_filename("Call 9876543210_261209_153012.m4a")
    assert p.phone == "9876543210" and p.contact_name is None
    assert p.called_at.isoformat() == "2026-12-09T15:30:12+05:30"
    assert parse_filename("Call +919876543210_261209_153012.m4a").phone == "9876543210"
    assert parse_filename("Call 09876543210_261209_153012.m4a").phone == "9876543210"
    assert parse_filename("Call 98765 43210_261209_153012.m4a").phone == "9876543210"


def test_contact_names():
    p = parse_filename("Call Sun Optics Shivam  Lalit_261209_153012.m4a")
    assert p.phone is None and p.contact_name == "Sun Optics Shivam Lalit"
    assert parse_filename("Call Rajesh Ji Sultanpur_261101_090000.m4a").contact_name == "Rajesh Ji Sultanpur"


def test_embedded_number_in_name():
    p = parse_filename("Call Amit Sharma 9876543210_261209_153012.m4a")
    assert p.phone == "9876543210" and p.contact_name == "Amit Sharma"


def test_old_format_and_duplicates():
    p = parse_filename("+91 98765 43210 2026-11-02 14-03-55.m4a")
    assert p.phone == "9876543210" and p.called_at.isoformat() == "2026-11-02T14:03:55+05:30"
    p = parse_filename("Meera BS Lead (Pune) 2026-11-02 14-03-55.m4a")
    assert p.phone is None and p.contact_name == "Meera BS Lead (Pune)"
    assert parse_filename("Call 9876543210_261209_153012 (1).m4a").phone == "9876543210"


def test_generic_and_short_numbers():
    assert parse_filename("Call Unknown_261209_153012.m4a").generic
    assert parse_filename("Call 1800123456_261209_153012.m4a").phone is None   # toll-free style, not a mobile
    assert normalise_phone("12345") is None


def test_closer_name():
    assert closer_name_from_owner("Rishabh Singh", "r@x.com") == "Rishabh Singh"
    assert closer_name_from_owner(None, "rishabh.singh@burgersinghonline.com") == "Rishabh Singh"
