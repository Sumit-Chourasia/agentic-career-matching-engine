"""Outreach grounding checks and the no-LLM template (pure)."""

from app.services.outreach_service import grounding_problems, template_draft

RESUME = "Backend engineer with 4 years of experience. Built Python FastAPI APIs. Phone (555) 010-0199."


def test_first_person_claims_must_be_on_resume():
    have = {"python", "fastapi", "docker"}
    assert grounding_problems("I've built Python and FastAPI services.", have, RESUME) == []
    probs = grounding_problems("I have deep Kubernetes experience.", have, RESUME)
    assert probs and "kubernetes" in probs[0]
    # describing the JOB's needs (not a first-person claim) is fine
    assert grounding_problems("Your team runs Kubernetes at scale.", have, RESUME) == []


def test_numbers_must_appear_as_whole_tokens():
    assert grounding_problems("I have 4 years of experience.", {"python"}, RESUME) == []
    probs = grounding_problems("I have 10 years of experience.", {"python"}, RESUME)  # "10" only inside 010-0199
    assert probs and "'10'" in probs[0]
    assert grounding_problems("I cut latency by 40%.", {"python"}, RESUME)


def test_template_uses_only_profile_facts_and_placeholders():
    facts = {"candidate": {"years_experience": 4.0, "years_basis": "explicitly_stated",
                           "skills": [{"skill": "python", "contexts": ["professional"]}, {"skill": "sqlite", "contexts": ["personal_project"]}]},
             "job": {"title": "Backend Engineer", "company": "Acme", "matched_skills": ["python", "sqlite"], "missing_required": ["go"]}}
    d = template_draft(facts, "email", "professional", None)
    assert "[Recipient name]" in d.body and "[Your name]" in d.body and d.subject
    assert "In my work I've used python" in d.body and "sqlite in projects" in d.body  # context respected
    assert " go" not in d.body.lower().replace("good", "")
    assert set(d.missing_information) == {"your name", "recipient's name"}
    assert grounding_problems(d.body, {"python", "sqlite"}, RESUME + " Backend Engineer Acme") == []


def test_template_never_labels_professional_skills_as_projects():
    skills = ["python", "flask", "postgresql", "pytest", "rest apis"]
    facts = {"candidate": {"years_experience": None, "years_basis": None,
                           "skills": [{"skill": s, "contexts": ["professional"]} for s in skills]},
             "job": {"title": "Python Developer", "company": "Acme", "matched_skills": skills, "missing_required": []}}
    d = template_draft(facts, "linkedin", "friendly", "Dana")
    assert "in projects" not in d.body and d.body.startswith("Hi Dana,")
    assert "years" not in d.body  # unknown experience is not mentioned
