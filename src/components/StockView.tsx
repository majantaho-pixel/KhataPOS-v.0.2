import React, { useMemo, useState } from 'react';
import {
  Search,
  Plus,
  X,
  Trash2,
  ChevronDown,
  ChevronUp,
  Package,
  FileText,
  Layers,
  ShieldAlert,
} from 'lucide-react';
import { Bill, Product, ProductType, StockLot } from '../types';
import { formatWeight } from '../data/defaultData';
import { roundCurrency, roundWeightKg } from '../utils/ledgerAccounting';
import { formatPakistanShortDate } from '../utils/pakistanTime';
import { sortPosProducts } from '../utils/recordsMetrics';
import { DeleteWarningModal } from './DeleteWarningModal';

export interface NewShipmentInput {
  qty: number;
  costPrice: number;
  note?: string;
}

interface StockViewProps {
  products: Product[];
  bills?: Bill[];
  stockLots?: StockLot[];
  securityConfigured?: boolean;
  onOpenSecuritySetup?: () => void;
  onOpenRateList: () => void;
  onSaveProduct: (
    product: Omit<Product, 'id'>,
    existingId?: string,
    newShipment?: NewShipmentInput | null
  ) => void;
  onDeleteProduct: (productId: string) => void;
  onNotify: (msg: string) => void;
}

type StockFilter = 'all' | 'low' | 'loose' | 'packed';

export const StockView: React.FC<StockViewProps> = ({
  products,
  bills = [],
  stockLots = [],
  securityConfigured = true,
  onOpenSecuritySetup,
  onOpenRateList,
  onSaveProduct,
  onDeleteProduct,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<StockFilter>('all');
  const [editingProduct, setEditingProduct] = useState<Product | 'new' | null>(null);
  const [showAdvancedDelete, setShowAdvancedDelete] = useState(false);
  const [pendingDeleteProduct, setPendingDeleteProduct] = useState<Product | null>(null);

  const [formName, setFormName] = useState('');
  const [formType, setFormType] = useState<ProductType>('loose');
  const [formPrice, setFormPrice] = useState('');
  const [formCostPrice, setFormCostPrice] = useState('');
  const [formStock, setFormStock] = useState('');
  const [formLowLimit, setFormLowLimit] = useState('5');

  // Optional FIFO Stock Shipment batch inputs when editing an existing product
  const [receiveShipmentMode, setReceiveShipmentMode] = useState(false);
  const [shipmentQtyInput, setShipmentQtyInput] = useState('');
  const [shipmentCostInput, setShipmentCostInput] = useState('');
  const [shipmentNoteInput, setShipmentNoteInput] = useState('');

  const lowCount = products.filter((p) => p.stock <= p.lowLimit).length;

  const sortedProducts = useMemo(
    () => sortPosProducts(products, bills, 'best_selling'),
    [products, bills]
  );

  const filtered = sortedProducts.filter((p) => {
    const matchesFilter =
      filter === 'all' ||
      (filter === 'low' ? p.stock <= p.lowLimit : p.type === filter);
    const matchesSearch = p.name.toLowerCase().includes(search.toLowerCase());
    return matchesFilter && matchesSearch;
  });

  const activeLotsForEditing = useMemo(() => {
    if (!editingProduct || editingProduct === 'new') return [];
    return stockLots
      .filter((l) => l.productId === editingProduct.id && l.remainingQty > 0)
      .sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
  }, [editingProduct, stockLots]);

  const openModal = (p: Product | 'new') => {
    setEditingProduct(p);
    setShowAdvancedDelete(false);
    setReceiveShipmentMode(false);
    setShipmentQtyInput('');
    setShipmentCostInput('');
    setShipmentNoteInput('');
    if (p === 'new') {
      setFormName('');
      setFormType('loose');
      setFormPrice('');
      setFormCostPrice('');
      setFormStock('');
      setFormLowLimit('5');
    } else {
      setFormName(p.name);
      setFormType(p.type);
      setFormPrice(String(p.price));
      setFormCostPrice(String(p.costPrice ?? Math.round(p.price * 0.88)));
      setFormStock(String(p.stock));
      setFormLowLimit(String(p.lowLimit));
      setShipmentCostInput(String(p.costPrice ?? Math.round(p.price * 0.88)));
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const rawPrice = Number(formPrice);
    const rawCost = formCostPrice.trim() === '' ? 0 : Number(formCostPrice);
    const rawStock = formStock.trim() === '' ? 0 : Number(formStock);
    const rawLowLimit = formLowLimit.trim() === '' ? 5 : Number(formLowLimit);

    if (!formName.trim() || !Number.isFinite(rawPrice) || rawPrice <= 0) {
      onNotify('Enter a valid product name and positive selling rate');
      return;
    }
    if (!Number.isFinite(rawCost) || rawCost < 0) {
      onNotify('Enter a valid non-negative cost price');
      return;
    }
    if (!Number.isFinite(rawStock) || rawStock < 0) {
      onNotify('Stock cannot be negative');
      return;
    }
    if (!Number.isFinite(rawLowLimit) || rawLowLimit < 0) {
      onNotify('Low stock alert limit cannot be negative');
      return;
    }

    let shipmentPayload: NewShipmentInput | null = null;
    let finalRawStock = rawStock;
    let finalCostPrice = roundCurrency(rawCost);

    if (editingProduct && editingProduct !== 'new' && receiveShipmentMode) {
      const addedQtyRaw = Number(shipmentQtyInput);
      const batchCostRaw =
        shipmentCostInput.trim() === '' ? finalCostPrice : Number(shipmentCostInput);

      if (!Number.isFinite(addedQtyRaw) || addedQtyRaw <= 0) {
        onNotify('Enter a positive added shipment quantity');
        return;
      }
      if (!Number.isFinite(batchCostRaw) || batchCostRaw < 0) {
        onNotify('Enter a valid non-negative batch purchase cost');
        return;
      }

      const cleanAddedQty =
        formType === 'loose' ? roundWeightKg(addedQtyRaw) : Math.round(addedQtyRaw);
      if (cleanAddedQty <= 0) {
        onNotify('Shipment quantity must be positive');
        return;
      }

      finalRawStock = editingProduct.stock + cleanAddedQty;
      finalCostPrice = roundCurrency(batchCostRaw);
      shipmentPayload = {
        qty: cleanAddedQty,
        costPrice: finalCostPrice,
        note: shipmentNoteInput.trim() || undefined,
      };
    }

    const price = roundCurrency(rawPrice);
    const stock = formType === 'loose' ? roundWeightKg(finalRawStock) : Math.round(finalRawStock);
    const lowLimit = formType === 'loose' ? roundWeightKg(rawLowLimit) : Math.round(rawLowLimit);

    onSaveProduct(
      {
        name: formName.trim(),
        type: formType,
        price,
        costPrice: finalCostPrice,
        stock,
        lowLimit,
      },
      editingProduct && editingProduct !== 'new' ? editingProduct.id : undefined,
      shipmentPayload
    );
    setEditingProduct(null);
  };

  const parsedSell = parseFloat(formPrice) || 0;
  const parsedCost = parseFloat(formCostPrice) || 0;
  const unitProfit = parsedSell - parsedCost;
  const unitMarginPct = parsedSell > 0 ? (unitProfit / parsedSell) * 100 : 0;
  const unitLabel = formType === 'loose' ? 'KG' : 'Item';

  return (
    <div className="space-y-4">
      {!securityConfigured && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900">
              <strong>Security Lock Not Configured:</strong> Set a PIN or Biometric Lock in Settings
              to protect Stock &amp; Settings from unauthorized access.
            </div>
          </div>
          {onOpenSecuritySetup && (
            <button
              type="button"
              onClick={onOpenSecuritySetup}
              className="min-h-[36px] px-3 py-1.5 bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold rounded-xl whitespace-nowrap"
            >
              Configure Lock
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Inventory ({products.length})</h2>
          <p className="text-xs text-slate-500">Tap any item to update price, cost, or stock</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenRateList}
            className="min-h-[44px] px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-sm font-semibold rounded-xl flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <FileText className="w-4 h-4 text-emerald-700" />
            <span>Rate List</span>
          </button>
          <button
            type="button"
            onClick={() => openModal('new')}
            className="min-h-[44px] px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-xl flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Add Item</span>
          </button>
        </div>
      </div>

      {products.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto mb-3">
            <Package className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-900">No Products Added Yet</h3>
          <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
            Add your own shop items with Per KG or Per Item pricing, cost price, and stock.
          </p>
          <button
            type="button"
            onClick={() => openModal('new')}
            className="mt-4 min-h-[44px] px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-xl inline-flex items-center gap-2 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Add First Product</span>
          </button>
        </div>
      ) : (
        <>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search inventory..."
              className="w-full min-h-[44px] pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'low', label: `Low Stock (${lowCount})` },
                { id: 'loose', label: 'Loose / KG' },
                { id: 'packed', label: 'Packed / Item' },
              ] as { id: StockFilter; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                  filter === tab.id
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {filtered.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
              No inventory items match this filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {filtered.map((p) => {
                const isLoose = p.type === 'loose';
                const isLow = p.stock <= p.lowLimit;
                const activeBatchCount = stockLots.filter(
                  (l) => l.productId === p.id && l.remainingQty > 0
                ).length;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => openModal(p)}
                    className="w-full text-left bg-white border border-slate-200 hover:border-slate-300 rounded-2xl p-4 flex items-center justify-between gap-3 transition-all active:scale-[0.99]"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-slate-500 tabular-nums">
                        {isLoose ? 'Per KG' : 'Per Item'} <span aria-hidden="true">·</span> Sale Rs.{' '}
                        {p.price}
                        <span aria-hidden="true"> · </span>Cost Rs. {p.costPrice}
                      </div>
                      <div className="font-bold text-slate-900 truncate mt-0.5">{p.name}</div>
                      {activeBatchCount > 1 && (
                        <div className="text-[10px] font-semibold text-emerald-700 mt-0.5">
                          {activeBatchCount} FIFO cost batches
                        </div>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`text-sm font-bold tabular-nums ${
                          isLow ? 'text-rose-600' : 'text-slate-900'
                        }`}
                      >
                        {isLoose ? formatWeight(p.stock) : `${p.stock} pcs`}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {isLow ? 'Low stock' : 'Tap to edit'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {editingProduct && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-xs"
          onClick={() => setEditingProduct(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl max-h-[92dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-200 rounded-full mx-auto mb-3 sm:hidden" />
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-slate-900">
                {editingProduct === 'new' ? 'Add New Product' : 'Edit Product'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                aria-label="Close"
                className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div>
                <label htmlFor="prod-name" className="block text-xs font-semibold text-slate-600 mb-1">
                  Product Name
                </label>
                <input
                  id="prod-name"
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Chini (Sugar), Cooking Oil 1L"
                  className="w-full min-h-[44px] px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-600 mb-1">
                  Pricing Unit
                </span>
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setFormType('loose')}
                    className={`min-h-[40px] rounded-lg text-xs font-semibold transition-all ${
                      formType === 'loose'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Per KG (Loose)
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormType('packed')}
                    className={`min-h-[40px] rounded-lg text-xs font-semibold transition-all ${
                      formType === 'packed'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Per Item (Packed)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="prod-price" className="block text-xs font-semibold text-slate-600 mb-1">
                    Selling Rate (Rs. / {unitLabel})
                  </label>
                  <input
                    id="prod-price"
                    type="number"
                    step="any"
                    value={formPrice}
                    onChange={(e) => setFormPrice(e.target.value)}
                    placeholder="160"
                    className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
                <div>
                  <label htmlFor="prod-cost" className="block text-xs font-semibold text-slate-600 mb-1">
                    {editingProduct === 'new'
                      ? `Cost Price (Rs. / ${unitLabel})`
                      : `Latest Cost (Rs. / ${unitLabel})`}
                  </label>
                  <input
                    id="prod-cost"
                    type="number"
                    step="any"
                    value={formCostPrice}
                    onChange={(e) => setFormCostPrice(e.target.value)}
                    placeholder="140"
                    className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              </div>

              {parsedSell > 0 && (
                <div className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs">
                  <span className="text-slate-600 font-medium">
                    Estimated Profit per {unitLabel}
                  </span>
                  <span
                    className={`font-bold tabular-nums ${
                      unitProfit >= 0 ? 'text-emerald-700' : 'text-rose-600'
                    }`}
                  >
                    Rs. {unitProfit.toFixed(0)} ({unitMarginPct.toFixed(1)}%)
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="prod-stock" className="block text-xs font-semibold text-slate-600 mb-1">
                    Current Stock ({formType === 'loose' ? 'KG' : 'Pcs'})
                  </label>
                  <input
                    id="prod-stock"
                    type="number"
                    step="any"
                    value={formStock}
                    disabled={receiveShipmentMode}
                    onChange={(e) => setFormStock(e.target.value)}
                    placeholder="25"
                    className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
                <div>
                  <label htmlFor="prod-low" className="block text-xs font-semibold text-slate-600 mb-1">
                    Low Alert ({formType === 'loose' ? 'KG' : 'Pcs'})
                  </label>
                  <input
                    id="prod-low"
                    type="number"
                    step="any"
                    value={formLowLimit}
                    onChange={(e) => setFormLowLimit(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 text-sm tabular-nums border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              </div>

              {editingProduct !== 'new' && (
                <div className="space-y-2.5 pt-1">
                  {/* Active FIFO Cost Batches */}
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-emerald-700" />
                        <span>Active Cost Batches (FIFO)</span>
                      </span>
                      <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                        {activeLotsForEditing.length}{' '}
                        {activeLotsForEditing.length === 1 ? 'batch' : 'batches'}
                      </span>
                    </div>
                    {activeLotsForEditing.length === 0 ? (
                      <p className="text-[11px] text-slate-500">
                        No remaining stock in batches. Add a new shipment below when new stock arrives.
                      </p>
                    ) : (
                      <div className="space-y-1 max-h-28 overflow-y-auto">
                        {activeLotsForEditing.map((lot, idx) => (
                          <div
                            key={lot.id}
                            className="flex items-center justify-between gap-2 text-[11px] bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 tabular-nums"
                          >
                            <div className="min-w-0 truncate text-slate-600">
                              <span className="font-bold text-slate-800">#{idx + 1}</span> ·{' '}
                              {formatPakistanShortDate(lot.receivedAt)}
                              {lot.note ? ` · ${lot.note}` : ''}
                            </div>
                            <div className="shrink-0 font-bold text-slate-900">
                              {formType === 'loose'
                                ? formatWeight(lot.remainingQty)
                                : `${lot.remainingQty} pcs`}{' '}
                              @ Rs. {lot.costPrice}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    <p className="text-[10px] text-slate-500 leading-snug">
                      Sales deduct oldest stock batches first (FIFO), preserving remaining old-batch costs automatically.
                    </p>
                  </div>

                  {/* Receive New Stock Shipment Toggle */}
                  <button
                    type="button"
                    onClick={() => setReceiveShipmentMode((prev) => !prev)}
                    className={`w-full min-h-[40px] px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-between transition-colors ${
                      receiveShipmentMode
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                        : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <span>+ Receive New Stock Shipment (New Cost Batch)</span>
                    {receiveShipmentMode ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </button>

                  {receiveShipmentMode && (
                    <div className="p-3 bg-emerald-50/60 border border-emerald-200 rounded-xl space-y-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label
                            htmlFor="ship-qty"
                            className="block text-[11px] font-semibold text-emerald-900 mb-1"
                          >
                            Added Qty ({formType === 'loose' ? 'KG' : 'Pcs'})
                          </label>
                          <input
                            id="ship-qty"
                            type="number"
                            step="any"
                            value={shipmentQtyInput}
                            onChange={(e) => setShipmentQtyInput(e.target.value)}
                            placeholder="10"
                            className="w-full min-h-[40px] px-3 py-1.5 text-sm tabular-nums bg-white border border-emerald-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="ship-cost"
                            className="block text-[11px] font-semibold text-emerald-900 mb-1"
                          >
                            Batch Cost (Rs. / {unitLabel})
                          </label>
                          <input
                            id="ship-cost"
                            type="number"
                            step="any"
                            value={shipmentCostInput}
                            onChange={(e) => setShipmentCostInput(e.target.value)}
                            placeholder="150"
                            className="w-full min-h-[40px] px-3 py-1.5 text-sm tabular-nums bg-white border border-emerald-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                        </div>
                      </div>
                      <div>
                        <label
                          htmlFor="ship-note"
                          className="block text-[11px] font-semibold text-emerald-900 mb-1"
                        >
                          Batch Note (Optional)
                        </label>
                        <input
                          id="ship-note"
                          type="text"
                          value={shipmentNoteInput}
                          onChange={(e) => setShipmentNoteInput(e.target.value)}
                          placeholder="e.g. Wholesale Mandi Purchase"
                          className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-white border border-emerald-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>
                      <div className="text-[11px] font-semibold text-emerald-900 tabular-nums">
                        New Total Stock:{' '}
                        {formType === 'loose'
                          ? formatWeight(editingProduct.stock + (Number(shipmentQtyInput) || 0))
                          : `${Math.round(editingProduct.stock + (Number(shipmentQtyInput) || 0))} pcs`}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <button
                type="submit"
                className="w-full min-h-[48px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition-colors"
              >
                {editingProduct === 'new'
                  ? 'Save New Item'
                  : receiveShipmentMode
                    ? 'Add Stock Shipment & Save'
                    : 'Update Item'}
              </button>

              {editingProduct !== 'new' && (
                <div className="pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedDelete((prev) => !prev)}
                    className="w-full min-h-[40px] px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center justify-between rounded-xl hover:bg-slate-50 transition-colors"
                  >
                    <span>Advanced / Remove Product</span>
                    {showAdvancedDelete ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </button>

                  {showAdvancedDelete && (
                    <div className="mt-2 p-3 bg-rose-50/70 border border-rose-200 rounded-xl">
                      <p className="text-[11px] text-rose-800 mb-2">
                        Removing a product takes it out of your active POS billing and stock list.
                      </p>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteProduct(editingProduct)}
                        className="w-full min-h-[40px] bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs rounded-lg flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove Product...</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      {pendingDeleteProduct && (
        <DeleteWarningModal
          title={`Delete "${pendingDeleteProduct.name}"?`}
          warningMessage={`You are about to permanently remove "${pendingDeleteProduct.name}" (Stock: ${
            pendingDeleteProduct.type === 'loose'
              ? formatWeight(pendingDeleteProduct.stock)
              : `${pendingDeleteProduct.stock} pcs`
          }) from your store inventory and POS billing. Past bills will not be erased.`}
          confirmLabel="Delete Product"
          onCancel={() => setPendingDeleteProduct(null)}
          onConfirm={() => {
            onDeleteProduct(pendingDeleteProduct.id);
            setPendingDeleteProduct(null);
            setEditingProduct(null);
          }}
        />
      )}
    </div>
  );
};
