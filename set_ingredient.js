// ==================== 配置区 ====================
const STOP_KEY = "h";         // 停止并保留进度
const CLEAR_CACHE_KEY = "l";  // 停止并删除进度，下次启动重新扫描
// 相对于游戏工作目录；不同服务器/维度/酿酒场请使用不同文件名。
const CACHE_FILE = "config/jsmacros/wine-barrels.json";

// 以下槽位使用玩家 Inventory 窗口编号：快捷栏第 1 格是 36，不是 0。
const EMPTY_BUCKET_SLOT = 36;
const START_BUCKET_COUNT = 16; // 空桶预留格容量
const MIN_TOTAL_BUCKETS = 10; // 启动时空桶 + 水桶最少总数
const WATER_FILL_TIMEOUT_TICKS = 40;
const WATER_CLICK_INTERVAL_TICKS = 10; // 每次打水后等待约 0.5 秒，再检查背包
const PLAYER_STORAGE_SLOTS = Array.from({length: 36}, (_, i) => i + 9);

const ZONE_SLOTS = {
    1: [9, 10, 11, 12, 13, 14, 15, 16, 17], // 水桶：9 格
    2: [18, 19, 20, 21, 22, 23, 24, 25, 26], // 主料：9 格
    3: [27, 28, 29],
    4: [30, 31, 32],
    5: [33, 34, 35]
};

const ZONE_TARGET_SLOTS = {
    1: 19,
    2: 21,
    3: 23,
    4: 24,
    5: 25
};
const FINAL_CLICK_SLOT = 49;

// ==================== 坐标集中配置（null 必须替换为整数） ====================
const IRON_BUCKET_CHEST = { x: 0, y: 0, z: 0 }; // 27 格空桶箱
const WATER_POSITION = { x: 0, y: 0, z: 0 }; // 玩家脚下站位，向下可取无限水
const RESTOCK_CHESTS = {
    2: { x: 0, y: 0, z: 0 }, // 主料，27 格
    3: { x: 0, y: 0, z: 0 }, // 辅料 1，27 格
    4: { x: 0, y: 0, z: 0 }, // 辅料 2，27 格
    5: { x: 0, y: 0, z: -0 }  // 辅料 3，27 格
};

const SCAN_RANGE = 2;
const PATH_TIMEOUT_TICKS = 600;  // 寻路最长等待时间（约30秒）

// ---- 容器尺寸常量 ----
// 补货容器 / 铁桶容器：27 格小箱子，总槽位 = 27 + 36 = 63
const RESTOCK_CONTAINER_SIZE = 27;
const RESTOCK_TOTAL_SLOTS = RESTOCK_CONTAINER_SIZE + 36;

// 工作木桶：54 格木桶，总槽位 = 54 + 36 = 90
const BARREL_CONTAINER_SIZE = 54;
const BARREL_TOTAL_SLOTS = BARREL_CONTAINER_SIZE + 36;

// 兼容旧变量名
const CONTAINER_SIZE = BARREL_CONTAINER_SIZE;      // 54
const GET_CONTAINER_SIZE = RESTOCK_CONTAINER_SIZE; // 27
const PLAYER_INVENTORY_SIZE = 46;
const EXPECTED_TOTAL_SLOTS = BARREL_TOTAL_SLOTS;   // 90

// ==================== Java 类型导入 ====================
const BaritoneAPI  = Java.type("baritone.api.BaritoneAPI");
const GoalBlock    = Java.type("baritone.api.pathing.goals.GoalBlock");
const GoalNear     = Java.type("baritone.api.pathing.goals.GoalNear");
const GoalGetToBlock  = Java.type("baritone.api.pathing.goals.GoalGetToBlock");
const BlockPos = Java.type("net.minecraft.core.BlockPos");

// ==================== Baritone 设置 ====================
function configureBaritone() {
    try {
        const settings = BaritoneAPI.getSettings();
        // 关闭破坏方块
        settings.allowBreak.value = false;
        // 关闭放置方块
        settings.allowPlace.value = false;
        //Chat.log("§a已设置 Baritone：禁止破坏/放置方块。");
    } catch (e) {
        Chat.log("§c设置 Baritone 参数时出错: " + e);
    }
}

// ==================== 强制退出 ====================
let stopRequested = false;
let clearCacheRequested = false;

const MinecraftKeyMapping = Java.type("net.minecraft.client.KeyMapping");
var keyEvent = JsMacros.on("Key", JavaWrapper.methodToJava((e) => {
    if (e.key == "key.keyboard." + STOP_KEY && e.action == 1) {
        stopRequested = true;
        Chat.log("§c收到强制退出信号，正在停止...");
    }
    if (e.key == "key.keyboard." + CLEAR_CACHE_KEY && e.action == 1) {
        clearCacheRequested = true;
        stopRequested = true;
        Chat.log("§e正在停止并清除缓存，下次启动重新扫描。");
    }
}));

function abortIfStopped() {
    if (stopRequested) {
        try { getBaritone().getPathingBehavior().cancelEverything(); } catch (e) {}
        throw new Error("STOP_REQUESTED");
    }
}

// ==================== 槽位转换工具 ====================
// 通用转换：根据容器大小计算窗口槽位
function playerSlotToWindowSlotWithSize(playerSlot, containerSize) {
    // 玩家背包主区：槽位 9-35 -> 容器之后
    if (playerSlot >= 9 && playerSlot <= 35) {
        return playerSlot - 9 + containerSize;
    }
    // 玩家快捷栏：槽位 36-44 -> 主背包之后
    if (playerSlot >= 36 && playerSlot <= 44) {
        return playerSlot - 36 + containerSize + 27;
    }
    return playerSlot;
}

// 27 格容器（补货容器 / 铁桶容器）
function playerSlotsToWindowSlots_27(playerSlots) {
    return playerSlots.map(s => playerSlotToWindowSlotWithSize(s, RESTOCK_CONTAINER_SIZE));
}

// 54 格容器（工作木桶）
function playerSlotsToWindowSlots_54(playerSlots) {
    return playerSlots.map(s => playerSlotToWindowSlotWithSize(s, BARREL_CONTAINER_SIZE));
}

// ==================== 状态记录 ====================
let savedLocation = null;
let allBarrels = [];
let pendingBarrels = [];
let completedBarrels = [];
let doneBarrels = [];

// ==================== Baritone 寻路封装 ====================
function getBaritone() {
    return BaritoneAPI.getProvider().getPrimaryBaritone();
}

function getPlayerContext() {
    return getBaritone().getPlayerContext();
}

function goToBlock(x, y, z, timeoutTicks) {
    timeoutTicks = timeoutTicks || PATH_TIMEOUT_TICKS;
    const baritone = getBaritone();

    baritone.getCustomGoalProcess().setGoalAndPath(new GoalBlock(x, y, z));

    for (let i = 0; i < timeoutTicks; i += 5) {
        if (stopRequested) {
            getBaritone().getPathingBehavior().cancelEverything();
            return false;
        }
        Client.waitTick(Math.min(5, timeoutTicks - i));
        if (!baritone.getCustomGoalProcess().isActive()) {
            const p = Player.getPlayer().getPos();
            return Math.floor(p.x) === x && Math.floor(p.y) === y && Math.floor(p.z) === z;
        }
    }

    baritone.getPathingBehavior().cancelEverything();
    return false;
}

function goToNear(x, y, z, range, timeoutTicks) {
    range = range || 2;
    timeoutTicks = timeoutTicks || PATH_TIMEOUT_TICKS;
    const baritone = getBaritone();

    baritone.getCustomGoalProcess().setGoalAndPath(new GoalNear(new BlockPos(x, y, z), range));

    for (let i = 0; i < timeoutTicks; i += 5) {
        if (stopRequested) {
            getBaritone().getPathingBehavior().cancelEverything();
            return false;
        }
        Client.waitTick(Math.min(5, timeoutTicks - i));
        if (!baritone.getCustomGoalProcess().isActive()) {
            const p = Player.getPlayer().getPos();
            const dx = Math.floor(p.x) - x, dy = Math.floor(p.y) - y, dz = Math.floor(p.z) - z;
            return dx * dx + dy * dy + dz * dz <= range * range;
        }
    }

    baritone.getPathingBehavior().cancelEverything();
    return false;
}

function stopBaritone() {
    getBaritone().getPathingBehavior().cancelEverything();
}

// ==================== 扫描木桶 ====================
function scanBarrels(range) {
    const provider = BaritoneAPI.getProvider();
    const scanner = provider.getWorldScanner();
    const ctx = getPlayerContext();

    const BlockOptionalMetaLookup = Java.type("baritone.api.utils.BlockOptionalMetaLookup");
    const filter = new BlockOptionalMetaLookup("minecraft:barrel");
    const javaList = scanner.scanChunkRadius(ctx, filter, -1, -1, range);

    const result = [];
    for (let i = 0; i < javaList.size(); i++) {
        result.push(javaList.get(i));
    }
    return result;
}

// ==================== 工具函数 ====================
// 安全取值：越界返回 null
function safeGetSlot(inv, slot) {
    if (!inv || slot < 0 || slot >= inv.getTotalSlots()) return null;
    return inv.getSlot(slot);
}

function isZoneEmpty(inv, slotList) {
    for (let slot of slotList) {
        let item = safeGetSlot(inv, slot);
        if (item && !item.isEmpty()) return false;
    }
    return true;
}

function getFirstNonEmptySlot(inv, slotList) {
    for (let slot of slotList) {
        let item = safeGetSlot(inv, slot);
        if (item && !item.isEmpty()) return slot;
    }
    return -1;
}

function getFirstEmptySlot(inv, slotList) {
    for (let slot of slotList) {
        let item = safeGetSlot(inv, slot);
        if (!item || item.isEmpty()) return slot;
    }
    return -1;
}

function isZoneFull(inv, slotList) {
    for (let slot of slotList) {
        let item = safeGetSlot(inv, slot);
        if (!item || item.isEmpty()) return false;
    }
    return true;
}

function countEmptySlots(inv, slotList) {
    let count = 0;
    for (let slot of slotList) {
        let item = safeGetSlot(inv, slot);
        if (!item || item.isEmpty()) count++;
    }
    return count;
}

// 判断当前打开的 Inventory 是否未达到期望总槽位（容器未完全打开）
function isPlayerInventoryOnly(inv, expectedTotalSlots) {
    if (!inv) return true;
    return inv.getTotalSlots() === 46
}

// 交互后轮询等待容器真正打开
// 返回：打开成功返回 Inventory；超时返回 null
function waitForContainerOpen(expectedTotalSlots, timeoutTicks) {
    timeoutTicks = timeoutTicks || 20;
    for (let i = 0; i < timeoutTicks; i++) {
        const inv = Player.openInventory();
        if (inv && inv.getTotalSlots() >= expectedTotalSlots) {
            return inv;
        }
        Client.waitTick(1);
    }
    return null;
}

// ==================== 位置记录与恢复 ====================
function savePlayerState() {
    const player = Player.getPlayer();
    const pos = player.getPos();
    savedLocation = {
        x: pos.x, y: pos.y, z: pos.z,
        yaw: player.getYaw(),
        pitch: player.getPitch()
    };
}

function restorePlayerState() {
    if (!savedLocation) return;

    goToNear(
        Math.floor(savedLocation.x),
        Math.floor(savedLocation.y),
        Math.floor(savedLocation.z),
        2
    );

    const player = Player.getPlayer();
    player.lookAt(savedLocation.x, savedLocation.y + player.getEyeHeight(), savedLocation.z);
    Client.waitTick(2);
    savedLocation = null;
}

// ==================== 移动与交互 ====================
function moveToBlock(blockX, blockY, blockZ) {
    return goToNear(blockX, blockY, blockZ, 2);
}

function getLookedAtBlock(maxDistance) {
    maxDistance = maxDistance || 6;
    const player = Player.getPlayer();
    const hit = player.rayTraceBlock(maxDistance, false);
    if (!hit) return null;
    return hit.getBlockPos();
}

function isSameBlockPos(pos, x, y, z) {
    if (!pos) return false;
    return pos.getX() === x && pos.getY() === y && pos.getZ() === z;
}

// 同一次运行内复用成功站位；候选按距离排序，避免随机移动原地踏步。
const interactionPositions = {};
function aimAtBlock(x, y, z) {
    const player = Player.getPlayer();
    const points = [[0.5, 0.5, 0.5], [0.5, 0.85, 0.5]];
    for (let h of [0.8, 0.5, 0.2]) {
        points.push([0.15, h, 0.5], [0.85, h, 0.5],
                    [0.5, h, 0.15], [0.5, h, 0.85]);
    }
    points.push([0.2, 0.98, 0.2], [0.8, 0.98, 0.2],
                [0.2, 0.98, 0.8], [0.8, 0.98, 0.8]);
    for (let point of points) {
        abortIfStopped();
        player.lookAt(x + point[0], y + point[1], z + point[2]);
        Client.waitTick(1);
        if (isSameBlockPos(getLookedAtBlock(6), x, y, z)) return true;
    }
    return false;
}

function interactionCandidates(x, y, z) {
    const p = Player.getPlayer().getPos();
    const result = [];
    // 先尝试玩家所在高度，再尝试木桶底部高度；到达后才确认视线。
    const heights = [Math.floor(p.y)];
    if (heights[0] !== y) heights.push(y);
    for (let h of heights) {
        for (let offset of [[1,0],[-1,0],[0,1],[0,-1],
                            [1,1],[1,-1],[-1,1],[-1,-1],
                            [2,0],[-2,0],[0,2],[0,-2]]) {
            result.push({x:x + offset[0], y:h, z:z + offset[1]});
        }
    }
    result.sort((a,b) =>
        ((a.x-p.x)**2 + (a.y-p.y)**2 + (a.z-p.z)**2) -
        ((b.x-p.x)**2 + (b.y-p.y)**2 + (b.z-p.z)**2));
    const cached = interactionPositions[x + "," + y + "," + z];
    if (cached) result.unshift(cached);
    return result.filter((v,i,arr) => arr.findIndex(q =>
        q.x === v.x && q.y === v.y && q.z === v.z) === i);
}

// ==================== 打开容器（三态返回） ====================
// 返回值语义：
//   Inventory  -> 成功打开目标容器
//   null       -> 暂时失败
//   "DONE"     -> 交互无反应，仅打开玩家栏（仅 allowDoneDetection=true 时）
// expectedTotalSlots: 期望的容器总槽位数（补货/铁桶 63，木桶 90）
function openBlockInventory(blockX, blockY, blockZ, maxRetries, allowDoneDetection, expectedTotalSlots) {
    maxRetries = maxRetries || 5;
    allowDoneDetection = allowDoneDetection === true;
    expectedTotalSlots = expectedTotalSlots || BARREL_TOTAL_SLOTS;
    let playerInventoryOnlyCount = 0;
    const candidates = interactionCandidates(blockX, blockY, blockZ);
    let candidateIndex = 0;
    function reposition() {
        while (candidateIndex < candidates.length) {
            abortIfStopped();
            const target = candidates[candidateIndex++];
            const p = Player.getPlayer().getPos();
            if (Math.floor(p.x) === target.x && Math.floor(p.y) === target.y &&
                Math.floor(p.z) === target.z) continue;
            if (goToBlock(target.x, target.y, target.z, 60)) return true;
        }
        return false;
    }

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        if (stopRequested) return null;

        const player = Player.getPlayer();

        if (attempt === 1 && !goToNear(blockX, blockY, blockZ, 2)) {
            if (stopRequested) return null;
            reposition();
            continue;
        }
        Client.waitTick(3);

        aimAtBlock(blockX, blockY, blockZ);

        const looked = getLookedAtBlock(6);
        if (!isSameBlockPos(looked, blockX, blockY, blockZ)) {
            if (stopRequested) return null;
            reposition();
            player.lookAt(blockX + 0.5, blockY + 0.5, blockZ + 0.5);
            continue;
        }

        player.interact();
        const inv = waitForContainerOpen(expectedTotalSlots, 20);

        if (!inv || isPlayerInventoryOnly(inv, expectedTotalSlots)) {
            if (stopRequested) return null;

            const lookedNow = getLookedAtBlock(6);
            if (!isSameBlockPos(lookedNow, blockX, blockY, blockZ)) {
                if (inv) inv.close();
                Client.waitTick(2);
                reposition();
                player.lookAt(blockX + 0.5, blockY + 0.5, blockZ + 0.5);
                continue;
            }

            if (!allowDoneDetection) {
                if (inv) inv.close();
                Client.waitTick(2);
                reposition();
                player.lookAt(blockX + 0.5, blockY + 0.5, blockZ + 0.5);
                continue;
            }

            playerInventoryOnlyCount++;

            if (inv) inv.close();
            Client.waitTick(2);

            if (playerInventoryOnlyCount >= 2) {
                return "DONE";
            }

            reposition();
            player.lookAt(blockX + 0.5, blockY + 0.5, blockZ + 0.5);
            continue;
        }

        const lookedAfter = getLookedAtBlock(6);
        if (!isSameBlockPos(lookedAfter, blockX, blockY, blockZ)) {
            if (stopRequested) return null;
            inv.close();
            Client.waitTick(2);
            reposition();
            continue;
        }

        const p = Player.getPlayer().getPos();
        interactionPositions[blockX + "," + blockY + "," + blockZ] =
            {x:Math.floor(p.x), y:Math.floor(p.y), z:Math.floor(p.z)};
        return inv;
    }

    return null;
}

// ==================== 补货逻辑 ====================
function validateWaterConfig() {
    for (const pos of [IRON_BUCKET_CHEST, WATER_POSITION,
                      RESTOCK_CHESTS[2], RESTOCK_CHESTS[3],
                      RESTOCK_CHESTS[4], RESTOCK_CHESTS[5]]) {
        if (![pos.x, pos.y, pos.z].every(Number.isInteger))
            throw new Error("请先填写配置区所有箱子和打水站位坐标。");
    }
    if (ZONE_SLOTS[1].length >= START_BUCKET_COUNT ||
        ZONE_SLOTS[1].includes(EMPTY_BUCKET_SLOT))
        throw new Error("水桶槽位须少于 16 格，且不能占用快捷栏第 1 格。");
}

function itemIs(inv, slot, id) {
    const item = safeGetSlot(inv, slot);
    return item && !item.isEmpty() && item.getItemId() === id;
}

function countPlayerBuckets(inv, containerSize, waterOnly) {
    let count = 0;
    for (const slot of PLAYER_STORAGE_SLOTS) {
        const ws = containerSize ? playerSlotToWindowSlotWithSize(slot, containerSize) : slot;
        if (itemIs(inv, ws, "minecraft:water_bucket") ||
            (!waterOnly && itemIs(inv, ws, "minecraft:bucket")))
            count += Number(inv.getSlot(ws).getCount());
    }
    return count;
}

function waterSlotsFull(inv, containerSize) {
    return ZONE_SLOTS[1].every(slot => itemIs(inv,
        containerSize ? playerSlotToWindowSlotWithSize(slot, containerSize) : slot,
        "minecraft:water_bucket"));
}

// 每次只移动一个物品，剩余放回来源；不使用快速移动，避免占用其他原料区。
function moveOne(inv, source, target) {
    abortIfStopped();
    inv.click(source, 0);
    Client.waitTick(3);
    inv.click(target, 1);
    Client.waitTick(3);
    inv.click(source, 0);
    Client.waitTick(3);
}

function organizeBuckets(inv, containerSize) {
    const mapped = slots => slots.map(slot => containerSize ?
        playerSlotToWindowSlotWithSize(slot, containerSize) : slot);
    const waterSlots = mapped(ZONE_SLOTS[1]);
    const storageSlots = mapped(PLAYER_STORAGE_SLOTS);
    const emptySlot = mapped([EMPTY_BUCKET_SLOT])[0];
    // 先把散落的水桶放回第 1 区，允许空桶暂时占用水桶槽位。
    for (const target of waterSlots) {
        if (itemIs(inv, target, "minecraft:water_bucket")) continue;
        const source = storageSlots.find(slot =>
            !waterSlots.includes(slot) && itemIs(inv, slot, "minecraft:water_bucket"));
        if (source === undefined) continue;
        const dst = safeGetSlot(inv, target);
        if (dst && !dst.isEmpty() && !itemIs(inv, target, "minecraft:bucket"))
            throw new Error("水桶预留槽 " + target + " 被其他物品占用。");
        const hadDestinationItem = dst && !dst.isEmpty();
        inv.click(source, 0); Client.waitTick(3);
        inv.click(target, 0); Client.waitTick(3);
        if (hadDestinationItem) { inv.click(source, 0); Client.waitTick(3); }
    }
    const reserved = safeGetSlot(inv, emptySlot);
    if (reserved && !reserved.isEmpty() &&
        !itemIs(inv, emptySlot, "minecraft:bucket"))
        throw new Error("请清空快捷栏第 1 格，预留给空铁桶。");
    for (const source of storageSlots) {
        if (source === emptySlot) continue;
        for (let n = 0; n < 16 && itemIs(inv, source, "minecraft:bucket"); n++) {
            const dst = safeGetSlot(inv, emptySlot);
            if (dst && !dst.isEmpty() && dst.getCount() >= START_BUCKET_COUNT) break;
            moveOne(inv, source, emptySlot);
        }
    }
}

// 启动合计不足 10 个时才取空桶，补到 10 个；10～16 个直接继续，更多也不丢弃。
function prepareStartingBuckets() {
    let inv = Player.openInventory();
    try {
        organizeBuckets(inv);
        if (countPlayerBuckets(inv, 0, false) >= MIN_TOTAL_BUCKETS) return true;
    } finally { inv.close(); }
    const pos = IRON_BUCKET_CHEST;
    inv = openBlockInventory(pos.x, pos.y, pos.z, 5, false, RESTOCK_TOTAL_SLOTS);
    if (!inv) return false;
    try {
        const target = playerSlotToWindowSlotWithSize(EMPTY_BUCKET_SLOT, 27);
        for (let source = 0; source < 27; source++) {
            for (let n = 0; n < 16 && itemIs(inv, source, "minecraft:bucket"); n++) {
                if (countPlayerBuckets(inv, 27, false) >= MIN_TOTAL_BUCKETS) return true;
                moveOne(inv, source, target);
            }
        }
        return countPlayerBuckets(inv, 27, false) >= MIN_TOTAL_BUCKETS;
    } finally { inv.close(); }
}

function refillWater() {
    let inv = Player.openInventory();
    try {
        organizeBuckets(inv);
        if (countPlayerBuckets(inv, 0, true) > 0) return true;
    } finally { inv.close(); }
    const pos = WATER_POSITION;
    if (!goToBlock(pos.x, pos.y, pos.z)) return false;
    stopBaritone();
    for (let attempt = 0; attempt < ZONE_SLOTS[1].length + 2; attempt++) {
        abortIfStopped();
        inv = Player.openInventory();
        let before;
        try {
            organizeBuckets(inv);
            if (waterSlotsFull(inv, 0)) return true;
            // 仅防止手持其他物品误操作，不以空桶数量变化判定打水成功。
            if (!itemIs(inv, EMPTY_BUCKET_SLOT, "minecraft:bucket")) return false;
            const target = ZONE_SLOTS[1].find(slot => !itemIs(inv, slot, "minecraft:water_bucket"));
            const item = safeGetSlot(inv, target);
            if (item && !item.isEmpty()) throw new Error("水桶预留槽 " + target + " 未清空。");
            before = PLAYER_STORAGE_SLOTS.filter(slot => itemIs(inv, slot, "minecraft:water_bucket")).length;
        } finally { inv.close(); }
        KeyBind.keyBind("key.hotbar.1", true);
        Client.waitTick(1);
        KeyBind.keyBind("key.hotbar.1", false);
        const player = Player.getPlayer();
        const here = player.getPos();
        player.lookAt(here.x, here.y - 2, here.z);
        Client.waitTick(2);
        player.interact();
        Client.waitTick(WATER_CLICK_INTERVAL_TICKS);
        let received = false;
        for (let tick = 0; tick < WATER_FILL_TIMEOUT_TICKS; tick++) {
            abortIfStopped();
            Client.waitTick(1);
            inv = Player.openInventory();
            try {
                const after = PLAYER_STORAGE_SLOTS.filter(slot => itemIs(inv, slot, "minecraft:water_bucket")).length;
                if (after > before) {
                    organizeBuckets(inv);
                    received = true;
                    break;
                }
            } finally { inv.close(); }
        }
        if (!received) {
            Chat.log("§c打水后未检测到新增水桶，请检查站位和下方水源。");
            return false;
        }
    }
    inv = Player.openInventory();
    try { organizeBuckets(inv); return waterSlotsFull(inv, 0); }
    finally { inv.close(); }
}

// 对指定区补货（27 格小箱子）
function restockZone(zoneId) {
    abortIfStopped();
    if (zoneId === 1) return refillWater();

    const chestPos = RESTOCK_CHESTS[zoneId];
    if (!chestPos) {
        Chat.log(`§c区 ${zoneId} 没有配置补货容器坐标。`);
        return false;
    }

    const cx = chestPos.x, cy = chestPos.y, cz = chestPos.z;


    // 补货容器：27 格，期望总槽位 63
    const inv = openBlockInventory(cx, cy, cz, 5, false, RESTOCK_TOTAL_SLOTS);
    Client.waitTick(3);
    if (!inv) {
        abortIfStopped();
        Chat.log(`§c无法打开区 ${zoneId} 的补货容器 (${cx}, ${cy}, ${cz})`);
        return false;
    }

    const playerSlotList = ZONE_SLOTS[zoneId];
    const windowSlotList = playerSlotsToWindowSlots_27(playerSlotList);

    let movedAny = false;

    for (let containerSlot = 0; containerSlot < RESTOCK_CONTAINER_SIZE; containerSlot++) {
        abortIfStopped();

        if (isZoneFull(inv, windowSlotList)) break;

        const item = safeGetSlot(inv, containerSlot);
        if (item && !item.isEmpty()) {
            const targetWindowSlot = getFirstEmptySlot(inv, windowSlotList);
            if (targetWindowSlot === -1) break;

            inv.click(containerSlot, 0);
            Client.waitTick(3);
            inv.click(targetWindowSlot, 0);
            Client.waitTick(3);
            movedAny = true;
        }
    }

    const full = isZoneFull(inv, windowSlotList);
    const emptyCount = countEmptySlots(inv, windowSlotList);

    inv.close();
    Client.waitTick(2);

    if (!movedAny) {
        Chat.log(`§c区 ${zoneId} 的补货容器里没有可用物品。`);
        return false;
    }

    if (!full) {
        Chat.log(`§e区 ${zoneId} 未补满，还缺 ${emptyCount} 个槽位。`);
    }

    return full;
}

function restockAllEmptyZones(emptyZones) {
    let allSuccess = true;
    for (let zoneId of emptyZones) {
        abortIfStopped();
        if (!restockZone(zoneId)) {
            allSuccess = false;
        }
        Client.waitTick(3);
    }
    return allSuccess;
}

// ==================== 核心工作逻辑 ====================
// 返回值：
//   true     -> 正常完成
//   "DONE"   -> 木桶已完成（交互无反应）
//   false    -> 暂时失败，可重试
function processBarrel(barrelPos) {
    abortIfStopped();

    const bx = barrelPos.getX();
    const by = barrelPos.getY();
    const bz = barrelPos.getZ();


    // 工作木桶：54 格，允许判定"已完成"
    let inv = openBlockInventory(bx, by, bz, 5, true, BARREL_TOTAL_SLOTS);

    if (inv === "DONE") {
        return "DONE";
    }

    if (!inv) {
        abortIfStopped();
        Chat.log(`§c无法打开木桶 (${bx}, ${by}, ${bz})`);
        return false;
    }

    organizeBuckets(inv, 54);
    let emptyZones = [];
    for (let zoneId in ZONE_SLOTS) {
        const windowSlots = playerSlotsToWindowSlots_54(ZONE_SLOTS[zoneId]);
        if (Number(zoneId) === 1 ? countPlayerBuckets(inv, 54, true) === 0 : isZoneEmpty(inv, windowSlots)) {
            emptyZones.push(parseInt(zoneId));
        }
    }

    if (emptyZones.length > 0) {
        inv.close();
        Client.waitTick(2);

        savePlayerState();
        const restockOk = restockAllEmptyZones(emptyZones);
        abortIfStopped();
        restorePlayerState();
        Client.waitTick(3);

        if (!restockOk) {
            abortIfStopped();
            Chat.log(`§c补货失败，跳过木桶 (${bx}, ${by}, ${bz})`);
            return false;
        }

        inv = openBlockInventory(bx, by, bz, 5, true, BARREL_TOTAL_SLOTS);

        if (inv === "DONE") {
            return "DONE";
        }

        if (!inv) {
            abortIfStopped();
            Chat.log(`§c补货后无法重新打开木桶 (${bx}, ${by}, ${bz})`);
            return false;
        }

        organizeBuckets(inv, 54);
        let stillEmpty = [];
        for (let zoneId in ZONE_SLOTS) {
            const windowSlots = playerSlotsToWindowSlots_54(ZONE_SLOTS[zoneId]);
            if (Number(zoneId) === 1 ? countPlayerBuckets(inv, 54, true) === 0 : isZoneEmpty(inv, windowSlots)) {
                stillEmpty.push(parseInt(zoneId));
            }
        }
        if (stillEmpty.length > 0) {
            inv.close();
            Client.waitTick(2);
            return false;
        }
    }

    // 装填木桶：1、2 区整组移动
    for (let zoneId of [1, 2]) {
        abortIfStopped();
        const windowSlots = playerSlotsToWindowSlots_54(ZONE_SLOTS[zoneId]);
        let srcSlot = getFirstNonEmptySlot(inv, windowSlots);
        if (srcSlot !== -1) {
            const dstSlot = ZONE_TARGET_SLOTS[zoneId];
            inv.click(srcSlot, 0);
            Client.waitTick(3);
            inv.click(dstSlot, 0);
            Client.waitTick(3);
        }
    }

    // 装填木桶：3、4、5 区单个移动
    for (let zoneId of [3, 4, 5]) {
        abortIfStopped();
        const windowSlots = playerSlotsToWindowSlots_54(ZONE_SLOTS[zoneId]);
        let srcSlot = getFirstNonEmptySlot(inv, windowSlots);
        if (srcSlot !== -1) {
            const dstSlot = ZONE_TARGET_SLOTS[zoneId];
            inv.click(srcSlot, 0);
            Client.waitTick(3);
            inv.click(dstSlot, 1);
            Client.waitTick(3);
            inv.click(srcSlot, 0);
            Client.waitTick(3);
        }
    }

    inv.click(FINAL_CLICK_SLOT);
    Client.waitTick(2);

    inv.close();
    Client.waitTick(2);
    return true;
}

// ==================== 持久化进度 ====================
const CacheFiles = Java.type("java.nio.file.Files");
const CachePaths = Java.type("java.nio.file.Paths");
const CacheMove = Java.type("java.nio.file.StandardCopyOption");
const CacheCharset = Java.type("java.nio.charset.StandardCharsets");
const cachePath = CachePaths.get(CACHE_FILE).toAbsolutePath();
let cacheData = null;
let cacheIndex = {};

function barrelKey(pos) { return pos.getX() + "," + pos.getY() + "," + pos.getZ(); }
function saveCache() {
    if (!cacheData || clearCacheRequested) return;
    cacheData.updatedAt = new Date().toISOString();
    CacheFiles.createDirectories(cachePath.getParent());
    const temp = CachePaths.get(cachePath.toString() + ".tmp");
    CacheFiles.writeString(temp, JSON.stringify(cacheData, null, 2), CacheCharset.UTF_8);
    try {
        CacheFiles.move(temp, cachePath, CacheMove.REPLACE_EXISTING, CacheMove.ATOMIC_MOVE);
    } catch (e) {
        // 文件系统不支持原子重命名时才降级；其他错误应保留旧缓存并停止。
        if (!String(e).includes("AtomicMoveNotSupportedException")) throw e;
        CacheFiles.move(temp, cachePath, CacheMove.REPLACE_EXISTING);
    }
}
function deleteCache() {
    CacheFiles.deleteIfExists(cachePath);
    CacheFiles.deleteIfExists(CachePaths.get(cachePath.toString() + ".tmp"));
    cacheData = null;
}
function loadOrScanBarrels() {
    if (CacheFiles.exists(cachePath)) {
        cacheData = JSON.parse(String(CacheFiles.readString(cachePath, CacheCharset.UTF_8)));
        if (cacheData.version !== 1 || !Array.isArray(cacheData.barrels))
            throw new Error("缓存格式错误；按清缓存键退出或手动删除：" + cachePath);
    } else {
        const scanned = scanBarrels(SCAN_RANGE);
        cacheData = {version:1, barrels:scanned.map(p => ({
            x:p.getX(), y:p.getY(), z:p.getZ(), status:"pending", attempts:0
        }))};
    }
    cacheIndex = {};
    for (const row of cacheData.barrels) {
        if (![row.x,row.y,row.z].every(Number.isInteger) ||
            !["pending","processing","failed","completed","done"].includes(row.status))
            throw new Error("缓存记录无效：" + cachePath);
        const key = row.x + "," + row.y + "," + row.z;
        if (cacheIndex[key]) throw new Error("缓存含重复坐标：" + key);
        cacheIndex[key] = row;
        // 上次中断时正在处理的木桶，交给原有 DONE 逻辑重新判断。
        if (row.status === "processing") row.status = "pending";
    }
    allBarrels = cacheData.barrels.map(r => new BlockPos(r.x,r.y,r.z));
    pendingBarrels = allBarrels.filter(p =>
        !["completed","done"].includes(cacheIndex[barrelKey(p)].status));
    completedBarrels = allBarrels.filter(p =>
        ["completed","done"].includes(cacheIndex[barrelKey(p)].status));
    doneBarrels = cacheData.barrels.filter(r => r.status === "done");
    saveCache();
    Chat.log("§e缓存：" + cachePath + "；待处理 " + pendingBarrels.length + " 个。");
}
function recordBarrel(pos, status) {
    const row = cacheIndex[barrelKey(pos)];
    row.status = status;
    if (status === "processing") row.attempts = (row.attempts || 0) + 1;
    row.updatedAt = new Date().toISOString();
    saveCache();
}

// ==================== 主流程 ====================
function main() {
    try {
        if (STOP_KEY === CLEAR_CACHE_KEY) throw new Error("停止键与清缓存键不能相同。");
        validateWaterConfig();
        configureBaritone();
        loadOrScanBarrels();

        if (allBarrels.length === 0) {
            deleteCache();
            Chat.log("§c附近没有找到任何木桶。");
            return;
        }

        Chat.log(`§a找到 ${allBarrels.length} 个木桶，开始处理。`);

        if (pendingBarrels.length === 0) {
            deleteCache();
            Chat.log("§a缓存中木桶已全部完成，缓存已清除。");
            return;
        }
        savePlayerState();
        if (!prepareStartingBuckets()) throw new Error("启动补桶失败，空桶和水桶合计需至少 10 个。");
        restorePlayerState();


        let index = 0;
        let failCount = 0;

        while (pendingBarrels.length > 0) {
            abortIfStopped();

            savePlayerState();

            const barrel = pendingBarrels[0];
            const bx = barrel.getX(), by = barrel.getY(), bz = barrel.getZ();

            recordBarrel(barrel, "processing");
            const result = processBarrel(barrel);
            recordBarrel(barrel, result === "DONE" ? "done" : result === true ? "completed" : "failed");
            abortIfStopped();

            if (result === "DONE") {
                completedBarrels.push(pendingBarrels.shift());
                doneBarrels.push({ x: bx, y: by, z: bz });
                failCount = 0;
            } else if (result === true) {
                completedBarrels.push(pendingBarrels.shift());
                failCount = 0;
            } else {
                pendingBarrels.push(pendingBarrels.shift());
                failCount++;

                if (failCount >= pendingBarrels.length) {
                    Chat.log("§c所有木桶都无法处理，退出。");
                    break;
                }
            }

            index++;
            Client.waitTick(5);
        }
        if (pendingBarrels.length === 0) {
            deleteCache();
            Chat.log("§a全部木桶处理完成，缓存已清除。");
        }
    } catch (e) {
        if (e && e.message === "STOP_REQUESTED") {
            Chat.log("§c已中断，退出主流程。");
        } else {
            Chat.log("§c主流程异常: " + e);
        }
    } finally {
        try { stopBaritone(); } catch (e) {}
        try {
            if (clearCacheRequested) {
                deleteCache();
                Chat.log("§e缓存已删除，下次启动将重新扫描。");
            }
        } catch (e) { Chat.log("§c删除缓存失败：" + e); }
        try { JsMacros.off("Key", keyEvent); } catch (e) {}
        Chat.log(`§a流程结束，共处理 ${completedBarrels.length} 个木桶（其中 ${doneBarrels.length} 个判定为已完成）。`);
    }
}

// 启动
main();
