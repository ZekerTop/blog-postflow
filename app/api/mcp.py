"""远程 MCP 接入端点（Streamable HTTP / JSON-RPC 2.0，Bearer Token 鉴权）。"""
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse

from ..services.mcp import MCPService
from .deps import get_mcp, require_mcp_token

router = APIRouter(prefix="/mcp", dependencies=[Depends(require_mcp_token)])


@router.post("")
async def mcp_post(request: Request, mcp: MCPService = Depends(get_mcp)):
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(
            {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
            status_code=400,
        )
    if not isinstance(body, dict):
        return JSONResponse(
            {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}},
            status_code=400,
        )
    if "id" not in body:
        return Response(status_code=202)
    return JSONResponse(await mcp.handle(body))


@router.get("")
async def mcp_get():
    return Response(status_code=405, headers={"Allow": "POST"})


@router.delete("")
async def mcp_delete():
    return Response(status_code=204)
