"use client"

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { Loader2, Trash2, Pencil, Check, X, Upload, Download, ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useToast } from "@/hooks/use-toast"
import { ITEM_CURRENCIES, type ItemCurrency } from "@/lib/transaction-currency"

const ITEMS_PAGE_SIZE = 10

type Props = { merchantId: string }

export type MerchantItemMainCategoryDto = { id: string; name: string; sortOrder: number; isActive: boolean }
export type MerchantItemCategoryDto = {
  id: string
  name: string
  sortOrder: number
  isActive: boolean
  mainCategoryId: string | null
}
export type MerchantItemDto = {
  id: string
  name: string
  price: number
  currency: ItemCurrency
  categoryId: string | null
  sortOrder: number
  isActive: boolean
}

const UNCATEGORIZED = "__uncategorized__"
const NO_MAIN_CATEGORY = "__no_main_category__"
const PRICE_PATTERN = /^\d{0,7}(\.\d{0,2})?$/
const GROUPS_PAGE_SIZE = 5

export function ItemsTab({ merchantId }: Props) {
  const { toast } = useToast()
  const [loading, setLoading] = useState(true)
  const [mainCategories, setMainCategories] = useState<MerchantItemMainCategoryDto[]>([])
  const [categories, setCategories] = useState<MerchantItemCategoryDto[]>([])
  const [items, setItems] = useState<MerchantItemDto[]>([])

  const [newMainCategoryName, setNewMainCategoryName] = useState("")
  const [addingMainCategory, setAddingMainCategory] = useState(false)
  const [deletingMainCategoryId, setDeletingMainCategoryId] = useState<string | null>(null)
  const [updatingCategoryMainId, setUpdatingCategoryMainId] = useState<string | null>(null)

  const [newCategoryName, setNewCategoryName] = useState("")
  const [newCategoryMainCategoryId, setNewCategoryMainCategoryId] = useState(NO_MAIN_CATEGORY)
  const [addingCategory, setAddingCategory] = useState(false)
  const [deletingCategoryId, setDeletingCategoryId] = useState<string | null>(null)

  const [itemForm, setItemForm] = useState<EditItemForm>({ name: "", price: "", currency: "ETB", categoryId: UNCATEGORIZED })
  const [addingItem, setAddingItem] = useState(false)

  const [editingItemId, setEditingItemId] = useState<string | null>(null)
  const [editItemForm, setEditItemForm] = useState<EditItemForm>({ name: "", price: "", currency: "ETB", categoryId: UNCATEGORIZED })
  const [savingItemId, setSavingItemId] = useState<string | null>(null)
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null)

  const [importing, setImporting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [groupsPage, setGroupsPage] = useState(0)

  const [bulkDeleteTargetIds, setBulkDeleteTargetIds] = useState<string[] | null>(null)
  const [bulkDeleting, setBulkDeleting] = useState(false)

  const requestBulkDelete = (ids: string[]) => {
    if (ids.length === 0) return
    setBulkDeleteTargetIds(ids)
  }

  const confirmBulkDelete = async () => {
    if (!bulkDeleteTargetIds || bulkDeleteTargetIds.length === 0) return
    setBulkDeleting(true)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: bulkDeleteTargetIds }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to delete items")
      toast({ title: "Items deleted", description: `${data.deletedCount ?? bulkDeleteTargetIds.length} item(s) removed.` })
      setBulkDeleteTargetIds(null)
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to delete items",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setBulkDeleting(false)
    }
  }

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items`)
      if (res.ok) {
        const data = await res.json()
        setMainCategories(data.mainCategories ?? [])
        setCategories(data.categories ?? [])
        setItems(data.items ?? [])
      }
    } catch {
      toast({ variant: "destructive", title: "Failed to load items" })
    } finally {
      setLoading(false)
    }
  }, [merchantId, toast])

  useEffect(() => {
    load()
  }, [load])

  const handleAddCategory = async () => {
    if (!newCategoryName.trim()) return
    setAddingCategory(true)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/categories`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newCategoryName.trim(),
          mainCategoryId: newCategoryMainCategoryId === NO_MAIN_CATEGORY ? null : newCategoryMainCategoryId,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to add category")
      setNewCategoryName("")
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to add category",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setAddingCategory(false)
    }
  }

  const handleDeleteCategory = async (categoryId: string) => {
    setDeletingCategoryId(categoryId)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/categories/${categoryId}`, {
        method: "DELETE",
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to delete category")
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to delete category",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setDeletingCategoryId(null)
    }
  }

  const handleAddMainCategory = async () => {
    if (!newMainCategoryName.trim()) return
    setAddingMainCategory(true)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/main-categories`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newMainCategoryName.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to add main category")
      setNewMainCategoryName("")
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to add main category",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setAddingMainCategory(false)
    }
  }

  const handleDeleteMainCategory = async (mainCategoryId: string) => {
    setDeletingMainCategoryId(mainCategoryId)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/main-categories/${mainCategoryId}`, {
        method: "DELETE",
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to delete main category")
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to delete main category",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setDeletingMainCategoryId(null)
    }
  }

  const handleSetCategoryMainCategory = async (categoryId: string, mainCategoryId: string) => {
    setUpdatingCategoryMainId(categoryId)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/categories/${categoryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mainCategoryId: mainCategoryId === NO_MAIN_CATEGORY ? null : mainCategoryId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to update category")
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to update category",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setUpdatingCategoryMainId(null)
    }
  }

  const handleImport = async (file: File) => {
    setImporting(true)
    const fd = new FormData()
    fd.append("file", file)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/import`, {
        method: "POST",
        body: fd,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Import failed")
      const parts = [`${data.created} added`, `${data.updated} updated`]
      if (data.parseErrors?.length) parts.push(`${data.parseErrors.length} skipped`)
      toast({ title: "Import complete", description: parts.join(", ") })
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Import failed",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setImporting(false)
      if (fileInputRef.current) fileInputRef.current.value = ""
    }
  }

  const downloadTemplate = () => {
    const csv =
      "Item Name,Price,Currency,Category,Main Category\nEspresso,70,ETB,Drinks,Bar\nEspresso,2,USD,Drinks,Bar\nBurger,250,ETB,Main Course,Kitchen\n"
    const blob = new Blob([csv], { type: "text/csv" })
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.setAttribute("hidden", "")
    a.setAttribute("href", url)
    a.setAttribute("download", "items_import_template.csv")
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.URL.revokeObjectURL(url)
  }

  const handleAddItem = async () => {
    if (!itemForm.name.trim() || !itemForm.price) return
    setAddingItem(true)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: itemForm.name.trim(),
          price: Number(itemForm.price),
          currency: itemForm.currency,
          categoryId: itemForm.categoryId === UNCATEGORIZED ? null : itemForm.categoryId,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to add item")
      setItemForm((p) => ({ name: "", price: "", currency: p.currency, categoryId: p.categoryId }))
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to add item",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setAddingItem(false)
    }
  }

  const startEditItem = (item: MerchantItemDto) => {
    setEditingItemId(item.id)
    setEditItemForm({ name: item.name, price: String(item.price), currency: item.currency ?? "ETB", categoryId: item.categoryId ?? UNCATEGORIZED })
  }

  const cancelEditItem = () => setEditingItemId(null)

  const handleSaveItem = async (itemId: string) => {
    if (!editItemForm.name.trim() || !editItemForm.price) return
    setSavingItemId(itemId)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/${itemId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editItemForm.name.trim(),
          price: Number(editItemForm.price),
          currency: editItemForm.currency,
          categoryId: editItemForm.categoryId === UNCATEGORIZED ? null : editItemForm.categoryId,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to update item")
      setEditingItemId(null)
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to update item",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setSavingItemId(null)
    }
  }

  const handleToggleItemActive = async (item: MerchantItemDto) => {
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !item.isActive }),
      })
      if (!res.ok) throw new Error("Failed")
      await load()
    } catch {
      toast({ variant: "destructive", title: "Failed to update item" })
    }
  }

  const handleDeleteItem = async (itemId: string) => {
    setDeletingItemId(itemId)
    try {
      const res = await fetch(`/api/merchants/${merchantId}/items/${itemId}`, { method: "DELETE" })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Failed to delete item")
      await load()
    } catch (e: unknown) {
      toast({
        variant: "destructive",
        title: "Failed to delete item",
        description: e instanceof Error ? e.message : "Try again",
      })
    } finally {
      setDeletingItemId(null)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  const groups = [
    ...categories.map((c) => ({ category: c as MerchantItemCategoryDto | null, items: items.filter((i) => i.categoryId === c.id) })),
    { category: null, items: items.filter((i) => i.categoryId === null) },
  ].filter((g) => g.category || g.items.length > 0)

  const groupsPageCount = Math.max(1, Math.ceil(groups.length / GROUPS_PAGE_SIZE))
  const safeGroupsPage = Math.min(groupsPage, groupsPageCount - 1)
  const pagedGroups = groups.slice(safeGroupsPage * GROUPS_PAGE_SIZE, safeGroupsPage * GROUPS_PAGE_SIZE + GROUPS_PAGE_SIZE)

  return (
    <div className="stack-y-6">
      <AlertDialog
        open={bulkDeleteTargetIds !== null}
        onOpenChange={(open) => {
          if (!open && !bulkDeleting) setBulkDeleteTargetIds(null)
        }}
      >
        <AlertDialogContent className="max-w-md rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete selected items?</AlertDialogTitle>
            <AlertDialogDescription>
              {bulkDeleteTargetIds?.length ?? 0} item(s) will be permanently removed. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkDeleting}>Cancel</AlertDialogCancel>
            <Button
              disabled={bulkDeleting}
              onClick={confirmBulkDelete}
              className="rounded-xl bg-rose-600 hover:bg-rose-700 text-white"
            >
              {bulkDeleting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Card className="rounded-2xl border-white/60 bg-white/80 shadow-xs">
        <CardHeader className="p-4 pb-2 sm:p-6 sm:pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base text-[#5b371f] sm:text-lg">
              Items & Categories
            </CardTitle>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.txt,.xlsx,.xls"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) handleImport(f)
                }}
              />
              <Button
                variant="outline"
                size="sm"
                className="h-8 rounded-xl text-xs"
                onClick={downloadTemplate}
              >
                <Download className="mr-1.5 h-3.5 w-3.5" />
                Template
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-8 rounded-xl text-xs"
                onClick={() => fileInputRef.current?.click()}
                disabled={importing}
              >
                {importing ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="mr-1.5 h-3.5 w-3.5" />
                )}
                {importing ? "Importing..." : "Import"}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="stack-y-4 p-4 pt-0 sm:p-6 sm:pt-0">

          <div className="stack-y-2 rounded-xl border border-black/5 bg-slate-50/60 p-3">
            <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Main categories (optional)
            </Label>
            <div className="flex flex-wrap items-center gap-1.5">
              {mainCategories.map((mc) => (
                <span
                  key={mc.id}
                  className="flex items-center gap-1.5 rounded-full border border-black/5 bg-white px-3 py-1 text-xs font-semibold text-slate-600"
                >
                  {mc.name}
                  <button
                    onClick={() => handleDeleteMainCategory(mc.id)}
                    disabled={deletingMainCategoryId === mc.id}
                    className="text-slate-300 transition-colors hover:text-rose-600"
                    aria-label={`Delete main category ${mc.name}`}
                  >
                    {deletingMainCategoryId === mc.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <X className="h-3 w-3" />
                    )}
                  </button>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Input
                value={newMainCategoryName}
                onChange={(e) => setNewMainCategoryName(e.target.value)}
                placeholder="e.g. Foods, Soft Drinks"
                className="h-10 min-w-0 flex-1 rounded-xl bg-white"
                maxLength={40}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    handleAddMainCategory()
                  }
                }}
              />
              <Button
                variant="outline"
                className="h-10 shrink-0 rounded-xl px-4"
                onClick={handleAddMainCategory}
                disabled={addingMainCategory || !newMainCategoryName.trim()}
              >
                {addingMainCategory && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Add
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-[1fr_auto] items-end gap-2 rounded-xl border border-black/5 bg-slate-50/60 p-3 sm:grid-cols-[1fr_auto_auto]">
            <div className="min-w-0 stack-y-1.5">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                New category (optional)
              </Label>
              <Input
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="e.g. Drinks, Main Course"
                className="h-10 rounded-xl bg-white"
                maxLength={40}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    handleAddCategory()
                  }
                }}
              />
            </div>
            {mainCategories.length > 0 && (
              <div className="order-last col-span-2 stack-y-1.5 sm:order-0 sm:col-span-1 sm:w-44">
                <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Main category</Label>
                <Select value={newCategoryMainCategoryId} onValueChange={setNewCategoryMainCategoryId}>
                  <SelectTrigger className="h-10 rounded-xl bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_MAIN_CATEGORY}>No main category</SelectItem>
                    {mainCategories.map((mc) => (
                      <SelectItem key={mc.id} value={mc.id}>
                        {mc.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <Button
              variant="outline"
              className="h-10 rounded-xl px-4"
              onClick={handleAddCategory}
              disabled={addingCategory || !newCategoryName.trim()}
            >
              {addingCategory && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Add
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-xl border border-amber-200 bg-amber-50/40 p-3 sm:grid-cols-[1fr_120px_100px_160px_auto]">
            <div className="col-span-2 min-w-0 stack-y-1.5 sm:col-span-1">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Item name</Label>
              <Input
                value={itemForm.name}
                onChange={(e) => setItemForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="e.g. Espresso"
                className="h-9 rounded-xl bg-white"
                maxLength={60}
              />
            </div>
            <div className="min-w-0 stack-y-1.5">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Price</Label>
              <Input
                value={itemForm.price}
                onChange={(e) => {
                  const val = e.target.value
                  if (val === "" || PRICE_PATTERN.test(val)) setItemForm((p) => ({ ...p, price: val }))
                }}
                placeholder="0.00"
                inputMode="decimal"
                className="h-9 rounded-xl bg-white"
              />
            </div>
            <div className="min-w-0 stack-y-1.5">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Currency</Label>
              <Select
                value={itemForm.currency}
                onValueChange={(v) => setItemForm((p) => ({ ...p, currency: v as ItemCurrency }))}
              >
                <SelectTrigger className="h-9 rounded-xl bg-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ITEM_CURRENCIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2 min-w-0 stack-y-1.5 sm:col-span-1">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Category</Label>
              <Select
                value={itemForm.categoryId}
                onValueChange={(v) => setItemForm((p) => ({ ...p, categoryId: v }))}
              >
                <SelectTrigger className="h-9 rounded-xl bg-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNCATEGORIZED}>No category</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2 flex items-end sm:col-span-1">
              <Button
                onClick={handleAddItem}
                disabled={addingItem || !itemForm.name.trim() || !itemForm.price}
                className="h-10 w-full rounded-xl border border-white/20 bg-linear-to-r from-[#f8b513] to-[#754319] text-white shadow-xs shadow-amber-950/15 hover:opacity-95 sm:h-9 sm:w-auto sm:px-4"
              >
                {addingItem && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Add item
              </Button>
            </div>
          </div>

          {items.length === 0 && categories.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-muted-foreground">
              No items configured yet. Add one above — it&apos;s optional.
            </div>
          ) : (
            <div className="stack-y-4">
              {pagedGroups.map(({ category, items: groupItems }) => {
                return (
                  <div key={category?.id ?? "uncategorized"} className="overflow-hidden rounded-xl border border-black/5">
                    <div className="flex items-center justify-between gap-2 border-b border-black/5 bg-slate-50 px-3 py-2 sm:px-4">
                      <p className="min-w-0 truncate text-xs font-bold uppercase tracking-wide text-slate-500">
                        {category ? category.name : "Uncategorized"} ({groupItems.length})
                      </p>
                      <div className="flex items-center gap-2">
                        {category && mainCategories.length > 0 && (
                          <Select
                            value={category.mainCategoryId ?? NO_MAIN_CATEGORY}
                            onValueChange={(v) => handleSetCategoryMainCategory(category.id, v)}
                            disabled={updatingCategoryMainId === category.id}
                          >
                            <SelectTrigger className="h-7 w-36 rounded-lg border-none bg-transparent text-[10px] font-semibold text-slate-500">
                              <SelectValue placeholder="Main category" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NO_MAIN_CATEGORY}>No main category</SelectItem>
                              {mainCategories.map((mc) => (
                                <SelectItem key={mc.id} value={mc.id}>
                                  {mc.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                        {category && (
                        <button
                          onClick={() => handleDeleteCategory(category.id)}
                          disabled={deletingCategoryId === category.id}
                          className="text-slate-300 transition-colors hover:text-rose-600"
                          aria-label={`Delete category ${category.name}`}
                        >
                          {deletingCategoryId === category.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                        )}
                      </div>
                    </div>
                    <CategoryItemsList
                      items={groupItems}
                      categories={categories}
                      editingItemId={editingItemId}
                      editItemForm={editItemForm}
                      setEditItemForm={setEditItemForm}
                      savingItemId={savingItemId}
                      deletingItemId={deletingItemId}
                      onStartEdit={startEditItem}
                      onCancelEdit={cancelEditItem}
                      onSaveItem={handleSaveItem}
                      onToggleActive={handleToggleItemActive}
                      onDeleteItem={handleDeleteItem}
                      onBulkDeleteRequest={requestBulkDelete}
                    />
                  </div>
                )
              })}
              {groupsPageCount > 1 && (
                <div className="flex items-center justify-between pt-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 rounded-lg text-xs font-semibold text-slate-500 gap-1 px-2"
                    onClick={() => setGroupsPage((p) => Math.max(0, p - 1))}
                    disabled={safeGroupsPage === 0}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> Previous
                  </Button>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Page {safeGroupsPage + 1} of {groupsPageCount}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 rounded-lg text-xs font-semibold text-slate-500 gap-1 px-2"
                    onClick={() => setGroupsPage((p) => Math.min(groupsPageCount - 1, p + 1))}
                    disabled={safeGroupsPage >= groupsPageCount - 1}
                  >
                    Next <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

type EditItemForm = { name: string; price: string; currency: ItemCurrency; categoryId: string }

function CategoryItemsList({
  items,
  categories,
  editingItemId,
  editItemForm,
  setEditItemForm,
  savingItemId,
  deletingItemId,
  onStartEdit,
  onCancelEdit,
  onSaveItem,
  onToggleActive,
  onDeleteItem,
  onBulkDeleteRequest,
}: {
  items: MerchantItemDto[]
  categories: MerchantItemCategoryDto[]
  editingItemId: string | null
  editItemForm: EditItemForm
  setEditItemForm: Dispatch<SetStateAction<EditItemForm>>
  savingItemId: string | null
  deletingItemId: string | null
  onStartEdit: (item: MerchantItemDto) => void
  onCancelEdit: () => void
  onSaveItem: (itemId: string) => void
  onToggleActive: (item: MerchantItemDto) => void
  onDeleteItem: (itemId: string) => void
  onBulkDeleteRequest: (ids: string[]) => void
}) {
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  // Deleting/adding items in this group shifts the underlying list — drop any selection that
  // no longer makes sense rather than risk a stale bulk-delete target.
  useEffect(() => {
    setSelected(new Set())
  }, [items.length])

  if (items.length === 0) {
    return (
      <div className="px-4 py-4 text-center text-xs text-muted-foreground">
        No items in this category yet.
      </div>
    )
  }

  const pageCount = Math.max(1, Math.ceil(items.length / ITEMS_PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageItems = items.slice(safePage * ITEMS_PAGE_SIZE, safePage * ITEMS_PAGE_SIZE + ITEMS_PAGE_SIZE)
  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id))

  const toggleSelectAll = () => {
    setSelected(allSelected ? new Set() : new Set(items.map((item) => item.id)))
  }

  const toggleSelectOne = (itemId: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(itemId)) next.delete(itemId)
      else next.add(itemId)
      return next
    })
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-2 border-b border-black/5 bg-slate-50/50 px-3 py-1.5 sm:px-4">
        <label className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
          <Checkbox checked={allSelected} onCheckedChange={toggleSelectAll} />
          Select all ({items.length})
        </label>
        {selected.size > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 rounded-lg text-[10px] font-bold text-rose-600 hover:bg-rose-50 gap-1 px-2"
            onClick={() => onBulkDeleteRequest(Array.from(selected))}
          >
            <Trash2 className="h-3 w-3" /> Delete Selected ({selected.size})
          </Button>
        )}
      </div>
      <div className="divide-y divide-black/5">
        {pageItems.map((item) => (
          <div key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm sm:px-4">
            {editingItemId === item.id ? (
              <>
                <div className="grid min-w-0 flex-1 grid-cols-[1fr_5rem] gap-2 sm:flex sm:flex-wrap sm:items-center">
                  <Input
                    value={editItemForm.name}
                    onChange={(e) => setEditItemForm((p) => ({ ...p, name: e.target.value }))}
                    className="col-span-2 h-9 min-w-0 rounded-lg text-sm sm:h-8 sm:min-w-[120px] sm:flex-1"
                    autoFocus
                    maxLength={60}
                  />
                  <Input
                    value={editItemForm.price}
                    onChange={(e) => {
                      const val = e.target.value
                      if (val === "" || PRICE_PATTERN.test(val)) {
                        setEditItemForm((p) => ({ ...p, price: val }))
                      }
                    }}
                    className="h-9 min-w-0 rounded-lg text-sm sm:h-8 sm:w-24"
                    inputMode="decimal"
                  />
                  <Select
                    value={editItemForm.currency}
                    onValueChange={(v) => setEditItemForm((p) => ({ ...p, currency: v as ItemCurrency }))}
                  >
                    <SelectTrigger className="h-9 w-full rounded-lg text-xs sm:h-8 sm:w-20">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ITEM_CURRENCIES.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select
                    value={editItemForm.categoryId}
                    onValueChange={(v) => setEditItemForm((p) => ({ ...p, categoryId: v }))}
                  >
                    <SelectTrigger className="col-span-2 h-9 w-full rounded-lg text-xs sm:h-8 sm:w-36">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={UNCATEGORIZED}>No category</SelectItem>
                      {categories.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    onClick={() => onSaveItem(item.id)}
                    disabled={savingItemId === item.id || !editItemForm.name.trim() || !editItemForm.price}
                    className="text-emerald-600 hover:text-emerald-700 disabled:opacity-40"
                    aria-label="Save item"
                  >
                    {savingItemId === item.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Check className="h-4 w-4" />
                    )}
                  </button>
                  <button
                    onClick={onCancelEdit}
                    disabled={savingItemId === item.id}
                    className="text-slate-400 hover:text-slate-600"
                    aria-label="Cancel edit"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <Checkbox
                    checked={selected.has(item.id)}
                    onCheckedChange={() => toggleSelectOne(item.id)}
                    aria-label={`Select ${item.name}`}
                  />
                  <div className="min-w-0 sm:flex sm:items-center sm:gap-2">
                    <p className={`truncate ${item.isActive ? "" : "text-slate-400 line-through"}`}>{item.name}</p>
                    <p className="shrink-0 text-xs font-semibold text-[#754319]">
                      {item.currency ?? "ETB"} {item.price.toLocaleString()}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <Switch checked={item.isActive} onCheckedChange={() => onToggleActive(item)} />
                  <button
                    onClick={() => onStartEdit(item)}
                    className="text-slate-300 transition-colors hover:text-[#754319]"
                    aria-label="Edit item"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => onDeleteItem(item.id)}
                    disabled={deletingItemId === item.id}
                    className="text-slate-300 transition-colors hover:text-rose-600"
                    aria-label="Delete item"
                  >
                    {deletingItemId === item.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
      {pageCount > 1 && (
        <div className="flex items-center justify-between gap-2 border-t border-black/5 px-4 py-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 rounded-lg text-[10px] font-semibold text-slate-500 gap-1 px-2"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={safePage === 0}
          >
            <ChevronLeft className="h-3 w-3" /> Prev
          </Button>
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Page {safePage + 1} of {pageCount}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 rounded-lg text-[10px] font-semibold text-slate-500 gap-1 px-2"
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            disabled={safePage >= pageCount - 1}
          >
            Next <ChevronRight className="h-3 w-3" />
          </Button>
        </div>
      )}
    </div>
  )
}
