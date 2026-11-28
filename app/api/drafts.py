"""「草稿」页接口：列出 / 查看 / 新建 / 更新 / 删除服务端草稿。全部需要登录 + CSRF。"""
from fastapi import APIRouter, Depends

from ..services.drafts import DraftService
from .deps import get_drafts, require_login
from .schemas import DraftIn

router = APIRouter(prefix="/api/drafts", dependencies=[Depends(require_login)])


@router.get("")
async def list_drafts(drafts: DraftService = Depends(get_drafts)):
    return drafts.list()


@router.get("/{draft_id}")
async def get_draft(draft_id: int, drafts: DraftService = Depends(get_drafts)):
    return drafts.get(draft_id)


@router.post("")
async def create_draft(data: DraftIn, drafts: DraftService = Depends(get_drafts)):
    return drafts.create(data.model_dump())


@router.post("/{draft_id}")
async def update_draft(draft_id: int, data: DraftIn, drafts: DraftService = Depends(get_drafts)):
    return drafts.update(draft_id, data.model_dump())


@router.post("/{draft_id}/delete")
async def delete_draft(draft_id: int, drafts: DraftService = Depends(get_drafts)):
    return drafts.delete(draft_id)
