import { randomUUID } from "node:crypto";
import { BusinessException } from "../../../shared-kernel/businessException.js";
import { ERROR_MAP } from "../../../shared-kernel/errorMap.js";
import { masterDataCache } from "../../../shared-kernel/masterData/masterDataCache.js";
import { Card } from "../../player/domain/card.js";
import { Economy } from "../../player/domain/economy.js";
import { Inventory } from "../../player/domain/inventory.js";
import { Player } from "../../player/domain/player.js";
import type { PlayerRepository } from "../../player/domain/playerRepository.js";
import { verifyGoogleIdToken } from "../infrastructure/googleAuth.js";
import type { SocialAuthProvider } from "../infrastructure/socialAuthProvider.js";
import { createSession } from "../infrastructure/sessionStore.js";
import {
  createPendingRegistration,
  deletePendingRegistration,
  resolvePendingRegistration,
} from "../infrastructure/pendingRegistrationStore.js";
import { playerActor, writeAuditLog } from "../../../shared-kernel/auditLog.js";
import { COLLECTIONS } from "../../../shared-kernel/collectionNames.js";

/** 신규 플레이어에게 지급하는 초기 골드. */
const INITIAL_GOLD = 1000;

/** 최저 등급(GAME_DESIGN.md 1절 등급 순서 N < R < SR < SSR 중 최하위) — 신규 가입 시 이 등급에서 카드 1장을 랜덤으로 뽑아 지급한다. */
const STARTER_CARD_GRADE = "N";

/** 닉네임 최대 길이. */
const NICKNAME_MAX_LENGTH = 20;

/**
 * 소셜 로그인 시도 결과 — 기존 플레이어면 바로 세션이 발급되고("login"), 처음 보는
 * 사용자면 Player를 아직 만들지 않고 닉네임 입력을 기다린다("pending", CLAUDE.md
 * "인증 전략" 참고).
 * @author trisakion
 */
export type LoginResult =
  | { status: "login"; sessionToken: string }
  | { status: "pending"; token: string; defaultName: string };

/**
 * 신규 가입 시 지급할 시작 카드를 최저 등급 원형 중에서 균등 확률로 하나 뽑는다(등급 내
 * 드랍 가중치를 따로 두는 스테이지 카드 드랍과 달리, 시작 카드는 원형 종류만 다를 뿐
 * 전부 같은 등급이라 가중치를 둘 이유가 없다).
 * @throws {BusinessException} 최저 등급 원형이 시드되어 있지 않으면 AUTH.INTERNAL_ERROR(마스터 데이터 누락)
 */
function pickStarterCard(): Card {
  const templates = masterDataCache.getCardTemplatesByGrade(STARTER_CARD_GRADE);
  if (templates.length === 0) throw new BusinessException(ERROR_MAP.AUTH.INTERNAL_ERROR, { grade: STARTER_CARD_GRADE });
  const template = templates[Math.floor(Math.random() * templates.length)];
  return new Card(randomUUID(), template.templateId);
}

/**
 * 검증된 소셜 프로필로 로그인을 시도한다. 기존 플레이어면 바로 세션을 발급하고, 처음 보는
 * 사용자면 Player를 아직 만들지 않고 프로필을 Redis에 보류해둔 뒤 닉네임 입력을 기다린다
 * (`completeRegistration()`이 실제 생성을 담당) — CLAUDE.md "인증 전략" 참고. 어느 플로우든
 * 프로바이더 프로필 검증까지 끝낸 뒤 이 함수로 합류한다.
 * @param platformType 로그인 수단 식별자(예: "google", "facebook")
 * @param profile 검증된 소셜 프로필 — 프로바이더마다 원본 필드명은 달라도(구글 `sub`/페이스북 `id`
 *   등) 각 infrastructure 모듈이 이 공통 형태로 미리 변환해 넘긴다(별도 공유 타입 없이 구조적
 *   타이핑으로 충분해 새 타입을 만들지 않음)
 * @param playerRepository Player 영속성 포트
 * @returns 로그인 결과({@link LoginResult})
 */
async function loginOrRegister(
  platformType: string,
  profile: { sub: string; name?: string; email?: string; picture?: string },
  playerRepository: PlayerRepository,
): Promise<LoginResult> {
  const { sub: platformUserId, name, email, picture } = profile;

  const existing = await playerRepository.findByPlatform(platformType, platformUserId);
  if (existing) {
    await writeAuditLog(COLLECTIONS.LOG_AUTH, { ...playerActor(existing.playerId), targetPlayerId: existing.playerId, action: "login", changes: { platformType } });
    return { status: "login", sessionToken: await createSession(existing.playerId) };
  }

  const defaultName = name ?? "";
  const token = await createPendingRegistration({ platformType, platformUserId, name: defaultName, email: email ?? "", picture });
  return { status: "pending", token, defaultName };
}

/**
 * 닉네임 입력으로 가입을 완료한다 — 보류돼 있던 소셜 프로필을 Redis에서 꺼내 그제서야 Player를
 * 생성한다(최저 등급 원형 중 랜덤 1장, 초기 골드는 `loginOrRegister()`와 동일).
 * @param token `loginOrRegister()`가 발급한 가입 보류 토큰
 * @param nickname 사용자가 입력한 닉네임(플랫폼 기본값을 그대로 받아도 됨)
 * @param playerRepository Player 영속성 포트
 * @returns 발급된 세션 토큰
 * @throws {BusinessException} 토큰이 없거나 만료됐으면 AUTH.REGISTRATION_EXPIRED, 닉네임이
 *   비어있거나 너무 길면 AUTH.VALIDATION_FAILED
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-09-17 trisakion Player 생성 시 createdAt/lastLoginAt을 가입 시각으로 명시 설정
 */
export async function completeRegistration(token: string, nickname: string, playerRepository: PlayerRepository): Promise<string> {
  const pending = await resolvePendingRegistration(token);
  if (!pending) throw new BusinessException(ERROR_MAP.AUTH.REGISTRATION_EXPIRED, { token });

  const trimmedName = nickname.trim();
  if (!trimmedName || trimmedName.length > NICKNAME_MAX_LENGTH)
    throw new BusinessException(ERROR_MAP.AUTH.VALIDATION_FAILED, { nickname });

  const { platformType, platformUserId, email, picture } = pending;
  const starterCard = pickStarterCard();
  const now = new Date();
  const player = new Player(
    randomUUID(),
    0,
    platformType,
    platformUserId,
    trimmedName,
    email,
    picture,
    new Inventory([starterCard]),
    new Economy(INITIAL_GOLD),
    0,
    now,
    now,
  );
  await playerRepository.create(player);
  await deletePendingRegistration(token);

  // create()가 동시 최초 로그인 레이스로 조용히 무시됐을 수 있다 — 이 경우 위에서 만든 player.playerId는
  // 실제로 저장되지 않았으므로, 실제 저장된(먼저 이긴 쪽의) playerId를 다시 조회해 세션을 발급해야 한다.
  const persisted = await playerRepository.findByPlatform(platformType, platformUserId);
  // 이 요청이 실제로 생성에 성공했는지(playerId가 자신의 것인지)로 register/login을 구분한다 —
  // 레이스에서 졌다면(다른 요청이 먼저 만들었다면) 자신이 만든 starterCard/골드/닉네임은 실제로
  // 저장된 적이 없으므로, 그 값으로 "register" 로그를 남기면 사실과 다른 내용이 된다.
  const won = persisted!.playerId === player.playerId;
  await writeAuditLog(
    COLLECTIONS.LOG_AUTH,
    won
      ? {
          ...playerActor(persisted!.playerId),
          targetPlayerId: persisted!.playerId,
          action: "register",
          changes: { platformType, starterCardTemplateId: starterCard.templateId, initialGold: INITIAL_GOLD, name: trimmedName },
        }
      : { ...playerActor(persisted!.playerId), targetPlayerId: persisted!.playerId, action: "login", changes: { platformType } },
  );
  return createSession(persisted!.playerId);
}

/**
 * Google Identity Services 방식 로그인 — 프론트가 이미 발급받은 ID 토큰을 검증해 로그인을
 * 시도한다(신규 사용자면 닉네임 입력을 기다리는 보류 상태로 돌아감 — {@link LoginResult}).
 * @param idToken 프론트에서 받은 구글 ID 토큰(credential)
 * @param playerRepository Player 영속성 포트
 * @returns 로그인 결과
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
export async function loginWithGoogleIdToken(idToken: string, playerRepository: PlayerRepository): Promise<LoginResult> {
  const profile = await verifyGoogleIdToken(idToken);
  return loginOrRegister("google", profile, playerRepository);
}

/**
 * Authorization Code Flow 방식 로그인 — `SocialAuthProvider` 구현체 하나로 구글/페이스북(향후
 * 다른 프로바이더 포함) 전부를 처리한다. 프로바이더별 분기가 없어 새 프로바이더 추가 시 이
 * 함수는 건드릴 필요가 없다.
 * @param provider 콜백을 받은 프로바이더(구글 authorization_code, 페이스북 등)
 * @param code 콜백 쿼리로 받은 authorization code
 * @param playerRepository Player 영속성 포트
 * @returns 로그인 결과
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
export async function loginWithSocialProvider(provider: SocialAuthProvider, code: string, playerRepository: PlayerRepository): Promise<LoginResult> {
  const profile = await provider.exchangeAuthCode(code);
  return loginOrRegister(provider.platformType, profile, playerRepository);
}
