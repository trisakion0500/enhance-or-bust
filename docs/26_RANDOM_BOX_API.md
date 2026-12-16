# 26_RANDOM_BOX_API.md

에러 코드/응답 포맷 공통 규약은 `10_API_COMMON.md`, 상자 종류와 뽑기 규칙은
`01_GAME_DESIGN.md` 7-1절 참고.

다이아를 소모해 카드를 즉시 뽑는 엔드포인트. 다이아 차감과 카드 지급은 강화/합성과 동일하게
Redis 락 + 낙관적 락 재시도(`06_ENHANCEMENT_SYNTHESIS_SCENARIO.md`)로 원자 처리되며, 결과
카드는 우편을 거치지 않고 인벤토리에 바로 들어간다. 인벤토리가 슬롯 상한(`INVENTORY_SLOT_CAP`)에
도달해 있으면 다이아 차감 없이 거부한다. 뽑을 수 있는 상자 목록은 `GET /player/me`의 `randomBoxes`로 내려간다.

### `POST /random-box/grade-rate/:boxId/draw`

등급비율 상자를 뽑는다 — 상자의 등급 확률로 등급을 정한 뒤, 그 등급의 카드 원형 중 하나를
균등 추첨한다. **인증 필요.**

### `POST /random-box/custom/:boxId/draw`

커스텀 상자를 뽑는다 — 상자에 등록된 카드 원형 풀에서 가중치로 추첨한다. **인증 필요.**

### 공통 요청/응답

**Path 파라미터**: `boxId` — 뽑을 상자 ID. 요청 body는 없다.

**응답**
```json
{ "result": 0, "resultCardId": "card-9", "resultTemplateId": "SR_01", "diamond": 900 }
```

| 필드 | 설명 |
|---|---|
| `resultCardId` | 새로 지급된 카드 인스턴스 ID |
| `resultTemplateId` | 뽑힌 카드 원형 ID |
| `diamond` | 뽑기 후 남은 다이아 |

**에러**: 9002(미인증), 13000(상자 없음/비활성), 13001(인벤토리 상한 도달), 6002(다이아 부족), 13999(확률 테이블/가중치
풀이 비었거나 뽑힌 등급에 카드 원형이 없음 — 재추첨/폴백 없음), 1002(낙관적 락 재시도 초과),
1003(동시 요청, 락 획득 실패)
