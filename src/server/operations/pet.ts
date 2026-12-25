import {
	DEFAULT_PET_HAIR_ID,
	DEFAULT_PET_SKIN_ID,
	isPetHairId,
	isPetSkinId,
	PET_SKIN_IDS,
	type PetSkinId,
} from "@/domain/pet/pet-catalog";
import { getPetSkinPurchasePrice, normalizeOwnedPetSkins } from "@/domain/pet/pet-customization";
import { AppError } from "../errors";
import { getProfile, getWallet, type ProfileRow, requireProfile } from "../rows";
import type { Reader, UserWrite } from "../store";

const equippedSkin = (profile: ProfileRow | null): PetSkinId =>
	profile?.pet_skin && isPetSkinId(profile.pet_skin) ? profile.pet_skin : DEFAULT_PET_SKIN_ID;

function ownedSkins(profile: ProfileRow | null): PetSkinId[] {
	// Profiles from before skins were bought one by one only say which is worn,
	// so they own the catalog rather than risk being charged twice.
	if (profile && profile.owned_pet_skins === null) return [...PET_SKIN_IDS];
	return normalizeOwnedPetSkins(JSON.parse(profile?.owned_pet_skins ?? "[]"), equippedSkin(profile));
}

export async function get(db: Reader) {
	const [profile, wallet] = await Promise.all([getProfile(db), getWallet(db)]);
	return {
		skinId: equippedSkin(profile),
		hairId: profile?.pet_hair && isPetHairId(profile.pet_hair) ? profile.pet_hair : DEFAULT_PET_HAIR_ID,
		ownedSkinIds: ownedSkins(profile),
		balance: wallet?.balance ?? 0,
		xp: wallet?.xp ?? 0,
	};
}

export async function setHair(db: UserWrite, { hairId }: { hairId: string }) {
	if (!isPetHairId(hairId)) throw new AppError("UNKNOWN_HAIR", "Unknown hair color");
	await requireProfile(db);
	db.write("UPDATE profiles SET pet_hair = ?, updated_at = ? WHERE user_id = ?", hairId, Date.now(), db.user.id);
}

/** Wears a skin, paying for it the first time. */
export async function purchaseSkin(db: UserWrite, { skinId }: { skinId: string }) {
	if (!isPetSkinId(skinId)) throw new AppError("UNKNOWN_SKIN", "Unknown skin color");
	const [profile, wallet] = await Promise.all([requireProfile(db), getWallet(db)]);
	if (profile.pet_skin === skinId) return;
	const owned = ownedSkins(profile);
	const price = getPetSkinPurchasePrice(skinId, owned);
	const now = Date.now();
	if (price > (wallet?.balance ?? 0)) throw new AppError("NOT_ENOUGH_COINS", "Not enough coins");
	if (price > 0) db.write("UPDATE wallets SET balance = balance - ?, updated_at = ? WHERE user_id = ?", price, now, db.user.id);
	db.write(
		"UPDATE profiles SET pet_skin = ?, owned_pet_skins = ?, updated_at = ? WHERE user_id = ?",
		skinId, JSON.stringify([...new Set([...owned, skinId])]), now, db.user.id,
	);
}
