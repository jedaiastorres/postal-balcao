"use strict";

function pointCommissionRate(store, defaultRate) {
  const configured = store?.commission_percent;
  if (configured == null) return defaultRate;
  const percentage = Number(configured);
  if (!Number.isFinite(percentage)) return defaultRate;
  return Math.max(0, Math.min(0.50, percentage / 100));
}

function directPostalMaster(user) {
  return user?.role === "ADMIN" && !user.storeId;
}

// O vínculo é resolvido no servidor, inclusive para cliente fixo de um ponto.
function integratedCommissionRate(carrier, account, pointId, postalRate) {
  if (account?.role === "WL_MASTER" && !pointId) return postalRate;
  return pointCommissionRate({commission_percent:carrier.integrated_commission_percent}, 0);
}

function validCounterSelection(selection, user) {
  if (!selection || !Number.isFinite(Number(selection.providerCost))) return false;
  // Cotações antigas do MASTER tinham comissão zerada. Exigir nova simulação.
  if (directPostalMaster(user)) return selection.directMasterId === user.userId && !!user.userId;
  return !selection.directMasterId;
}

function externalPointAmount(user, pointTotal, freightCommission) {
  // A conta principal já recebe a parcela do MASTER Postal. Mantém os
  // repasses dos adicionais separados e evita um segundo split do frete.
  if (!directPostalMaster(user)) return pointTotal;
  return Math.max(0, Math.round(pointTotal * 100) - Math.round(freightCommission * 100)) / 100;
}

function sellPriceFromCost(cost, partnerCommissionRate, postalMarginRate) {
  // Comissão do ponto e margem Postal são percentuais do preço final.
  const partnerRate = Math.min(0.50, Math.max(0, Number(partnerCommissionRate || 0)));
  const retainedShare = 1 - partnerRate - postalMarginRate;
  if (retainedShare <= 0) throw new Error("Configuração de margens inválida.");
  const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const finalPrice = cost / retainedShare;
  return {
    salePrice: round2(finalPrice),
    partnerCommission: round2(finalPrice * partnerRate),
    postalMargin: round2(finalPrice * postalMarginRate)
  };
}

module.exports = { pointCommissionRate, sellPriceFromCost, directPostalMaster, integratedCommissionRate, validCounterSelection, externalPointAmount };
