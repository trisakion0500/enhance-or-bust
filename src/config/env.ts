/**
 * 환경변수 기반 프로젝트 설정값. 프로세스 시작 시 한 번 평가되어 전역에서 참조된다.
 * `??` 기본값이 있는 필드는 로컬 개발 기본값이고, 없는 필드(계정/비밀번호류)는 `.env`에서만 채워진다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
export const config = {
  port: Number(process.env.PORT ?? 3000),
  mongoUri: process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0",
  mongoAppDatabase: process.env.MONGO_APP_DATABASE ?? "enhance_or_bust",
  mongoAppUsername: process.env.MONGO_APP_USERNAME,
  mongoAppPassword: process.env.MONGO_APP_PASSWORD,
  mongoAppDatabaseLog: process.env.MONGO_APP_DATABASE_LOG ?? "enhance_or_bust_log",
  mongoAppUsernameLog: process.env.MONGO_APP_USERNAME_LOG,
  mongoAppPasswordLog: process.env.MONGO_APP_PASSWORD_LOG,
  redisUrl: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
  redisPassword: process.env.REDIS_PASSWORD,
  /** 로컬 개발용 Redis 하나를 여러 프로젝트가 같이 쓸 때 키 충돌을 막는 프리픽스. 모든 Redis 키 앞에 붙인다. */
  redisKeyPrefix: process.env.REDIS_KEY_PREFIX ?? "eob:",
  masterDataPollIntervalMs: Number(process.env.MASTER_DATA_POLL_INTERVAL_MS ?? 5 * 60 * 1000),
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  /** `id_token`(Google Identity Services, 기본값) 또는 `authorization_code`. */
  googleAuthFlow: (process.env.GOOGLE_AUTH_FLOW ?? "id_token") as "id_token" | "authorization_code",
  /** authorization_code 플로우 전용 — code를 토큰으로 교환할 때 필요. */
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  /** authorization_code 플로우 전용 — 구글 콘솔에 등록한 redirect URI와 정확히 일치해야 함. */
  googleRedirectUri: process.env.GOOGLE_REDIRECT_URI,
  facebookAppId: process.env.FACEBOOK_APP_ID,
  facebookAppSecret: process.env.FACEBOOK_APP_SECRET,
  /** 페이스북 콘솔의 유효한 OAuth 리디렉션 URI 목록과 정확히 일치해야 함. */
  facebookRedirectUri: process.env.FACEBOOK_REDIRECT_URI,
  sessionTtlSec: Number(process.env.SESSION_TTL_SEC ?? 7 * 24 * 60 * 60),
  /** 만료 우편 정리 배치 스케줄(cron 표현식). 기본값: 매월 1일 00시. */
  mailboxCleanupCron: process.env.MAILBOX_CLEANUP_CRON ?? "0 0 1 * *",
  /** 만료된 지 이 개월 수보다 오래된 우편만 정리 배치 삭제 대상(수령 여부 무관). */
  mailboxCleanupRetentionMonths: Number(process.env.MAILBOX_CLEANUP_RETENTION_MONTHS ?? 3),
  /** 인벤토리 슬롯 상한(장 수). 우편 수령(ClaimMail) 시점에 카드 첨부물 검증(초과 시 거부, 자세한 경계는 CLAUDE.md "Inventory 슬롯 상한 구현 노트" 참고). */
  inventorySlotCap: Number(process.env.INVENTORY_SLOT_CAP ?? 200),
  /** 전투 출전 스쿼드 최대 장수. */
  squadMaxSize: Number(process.env.SQUAD_MAX_SIZE ?? 5),
  /** gm_platform이 이 프로젝트(api_base_url)를 호출할 때 실어 보내는 X-API-Key와 대조할 값. 미설정 시 GM API를 전부 거부한다(401). */
  gmPlatformApiKey: process.env.GM_PLATFORM_API_KEY,
  /** coupon_platform 서버 주소(S2S 호출 대상, 예: http://localhost:3001). */
  couponPlatformBaseUrl: process.env.COUPON_PLATFORM_BASE_URL,
  /** coupon_platform에 등록된 이 프로젝트(project_code=EOB)의 project.api_key. */
  couponPlatformApiKey: process.env.COUPON_PLATFORM_API_KEY,
  /** 위 프로젝트의 평문 api_secret(발급 응답에 1회만 노출된 값을 그대로 보관). */
  couponPlatformApiSecret: process.env.COUPON_PLATFORM_API_SECRET,
  /** confirm 실패분 재처리 배치 스케줄(cron 표현식). 기본값: 매일 새벽 4시. */
  couponReconcileCron: process.env.COUPON_RECONCILE_CRON ?? "0 4 * * *",
  /** `confirm()` 즉시 재시도 간격(ms, 콤마 구분). 기본값 1초→3초 — 1회차 실패 후 1초, 2회차 실패 후 3초 대기하고 마지막(3회차)을 시도한다. */
  couponConfirmRetryDelaysMs: (process.env.COUPON_CONFIRM_RETRY_DELAYS_MS ?? "1000,3000").split(",").map(Number),
};
