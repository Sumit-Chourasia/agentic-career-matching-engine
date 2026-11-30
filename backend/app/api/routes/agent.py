"""Career-agent API. Every route is scoped to X-Session-ID; other sessions' ids return 404.

Message endpoints are sync `def` routes: FastAPI runs them in its threadpool, so a multi-second
Gemini turn blocks a worker thread, not the event loop.
"""

import uuid

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.api.deps import get_session_id
from app.api.errors import error_responses
from app.db.session import get_db
from app.schemas.agent import (
    AgentReply,
    ChatRequest,
    ConversationDetail,
    ConversationOut,
    CreateConversationRequest,
    MessageOut,
    SendMessageRequest,
)
from app.services import conversation_service as convs
from app.services.agent_service import check_turn_preconditions, handle_message
from app.services.embedding_service import Embedder, get_embedder
from app.services.llm_service import LLMClient, get_llm

router = APIRouter(prefix="/agent", tags=["agent"])


@router.post("/conversations", response_model=ConversationOut, status_code=status.HTTP_201_CREATED,
             responses=error_responses(401, 404))
def create_conversation(
    body: CreateConversationRequest | None = None,
    session_id: str = Depends(get_session_id), db: Session = Depends(get_db),
) -> ConversationOut:
    body = body or CreateConversationRequest()
    conv = convs.create_conversation(db, session_id, body.resume_id, body.title)
    return convs.conversation_detail(db, conv)


@router.get("/conversations", response_model=list[ConversationOut], responses=error_responses(401))
def list_conversations(session_id: str = Depends(get_session_id), db: Session = Depends(get_db)) -> list[ConversationOut]:
    return convs.list_conversations(db, session_id)


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail, responses=error_responses(401, 404))
def get_conversation(conversation_id: uuid.UUID, session_id: str = Depends(get_session_id),
                     db: Session = Depends(get_db)) -> ConversationDetail:
    return convs.conversation_detail(db, convs.get_owned_conversation(db, session_id, conversation_id))


@router.get("/conversations/{conversation_id}/messages", response_model=list[MessageOut], responses=error_responses(401, 404))
def get_messages(
    conversation_id: uuid.UUID, limit: int = Query(100, ge=1, le=500), before_seq: int | None = Query(None, ge=1),
    session_id: str = Depends(get_session_id), db: Session = Depends(get_db),
) -> list[MessageOut]:
    conv = convs.get_owned_conversation(db, session_id, conversation_id)
    return convs.public_messages(db, conv, limit=limit, before_seq=before_seq)


@router.delete("/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT, responses=error_responses(401, 404))
def delete_conversation(conversation_id: uuid.UUID, session_id: str = Depends(get_session_id),
                        db: Session = Depends(get_db)) -> Response:
    convs.delete_conversation(db, convs.get_owned_conversation(db, session_id, conversation_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/conversations/{conversation_id}/messages", response_model=AgentReply,
             responses=error_responses(401, 404, 409, 503))
def send_message(
    conversation_id: uuid.UUID, body: SendMessageRequest,
    session_id: str = Depends(get_session_id), db: Session = Depends(get_db),
    llm: LLMClient | None = Depends(get_llm), embedder: Embedder | None = Depends(get_embedder),
) -> AgentReply:
    conv = convs.get_owned_conversation(db, session_id, conversation_id)
    return handle_message(db, session_id=session_id, conv=conv, text=body.message, resume_id=body.resume_id,
                          llm=llm, embedder=embedder)


@router.post("/chat", response_model=AgentReply, responses=error_responses(401, 404, 409, 503))
def chat(
    body: ChatRequest, session_id: str = Depends(get_session_id), db: Session = Depends(get_db),
    llm: LLMClient | None = Depends(get_llm), embedder: Embedder | None = Depends(get_embedder),
) -> AgentReply:
    """Convenience endpoint: continues `conversation_id`, or starts a new conversation.

    A new conversation is created only after the request's prerequisites pass (resume
    ownership, model availability); if the turn still fails (e.g. 409, internal error), the
    conversation created for it is removed -- the client never received its id."""
    if body.conversation_id is not None:
        conv = convs.get_owned_conversation(db, session_id, body.conversation_id)
        return handle_message(db, session_id=session_id, conv=conv, text=body.message, resume_id=body.resume_id,
                              llm=llm, embedder=embedder)

    check_turn_preconditions(db, session_id=session_id, text=body.message, resume_id=body.resume_id,
                             current_resume_id=None, llm=llm)
    conv = convs.create_conversation(db, session_id, body.resume_id, None)
    try:
        return handle_message(db, session_id=session_id, conv=conv, text=body.message, resume_id=body.resume_id,
                              llm=llm, embedder=embedder)
    except Exception:
        db.rollback()
        convs.delete_conversation(db, conv)  # cascades any partial messages/searches
        raise
