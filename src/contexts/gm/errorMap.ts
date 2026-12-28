import type { ErrorEntry } from "../../shared-kernel/errorEntry.js";

/**
 * gm_platform 연동(X-API-Key로 인증하는 GM 운영 API) 에러 정의. 코드 대역은 10000번대 고정.
 * @author trisakion
 */
export const GM_ERROR_MAP = {
  VALIDATION_FAILED: { code: 10000, httpStatus: 400, message: "요청 값이 올바르지 않습니다." },
  UNAUTHORIZED:      { code: 10001, httpStatus: 401, message: "인증에 실패했습니다." },
  NOT_FOUND:         { code: 10002, httpStatus: 404, message: "요청한 플레이어를 찾을 수 없습니다." },
  REFERENCED_CANNOT_DELETE: { code: 10003, httpStatus: 409, message: "이미 연결된 데이터가 사용중이므로 삭제할 수 없습니다.(플레이어 보유 카드 / 스테이지 카드 드랍 / 출석 보상 / 랜덤박스 확률·가중치 / 미수령 우편 등)" },
  IDEMPOTENCY_KEY_CONFLICT: { code: 10004, httpStatus: 409, message: "같은 멱등 키로 다른 내용의 지급이 이미 처리되었습니다." },
  INTERNAL_ERROR:    { code: 10999, httpStatus: 500, message: "일시적인 서버 오류입니다. 잠시 후 다시 시도해주세요." },
} satisfies Record<string, ErrorEntry>;
