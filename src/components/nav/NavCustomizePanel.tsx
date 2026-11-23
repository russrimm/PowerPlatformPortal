'use client';

import React, { useRef } from 'react';
import { XMarkIcon, EyeIcon, EyeSlashIcon, ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import { Button } from '@/app/components/ui/Button';
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { isNavItemHidden, type NavGroupModel, type NavItemModel } from './navModel';

interface NavCustomizePanelProps {
  isOpen: boolean;
  onClose: () => void;
  navGroups: NavGroupModel[];
  hiddenItems: string[];
  onToggleHidden: (itemId: string) => void;
  onReset: () => void;
}

function ItemRow({
  item,
  depth,
  hiddenItems,
  onToggleHidden,
}: {
  item: NavItemModel;
  depth: number;
  hiddenItems: string[];
  onToggleHidden: (id: string) => void;
}) {
  const isHidden = isNavItemHidden(item, new Set(hiddenItems));
  const Icon = item.icon;

  return (
    <li>
      <div
        className="flex items-center justify-between gap-3 py-1.5 pr-2"
        style={{ paddingInlineStart: `${0.5 + Math.min(depth, 3) * 0.75}rem` }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {Icon && <Icon aria-hidden="true" className="portal-nav-muted w-4 h-4 shrink-0" />}
          <div className="min-w-0">
            <span className={`block text-sm [overflow-wrap:anywhere] ${depth === 0 ? 'font-medium' : ''}`}>
              {item.label}
            </span>
            {isHidden && <span className="portal-nav-muted text-xs">Hidden</span>}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => onToggleHidden(item.id)}
          className="shrink-0"
          aria-label={isHidden ? `Show ${item.label}` : `Hide ${item.label}`}
          title={isHidden ? 'Show' : 'Hide'}
        >
          {isHidden
            ? <EyeSlashIcon aria-hidden="true" className="w-4 h-4" />
            : <EyeIcon aria-hidden="true" className="w-4 h-4" />}
        </Button>
      </div>
      {item.children?.length ? (
        <ul>
          {item.children.map((child) => (
            <ItemRow
              key={child.id}
              item={child}
              depth={depth + 1}
              hiddenItems={hiddenItems}
              onToggleHidden={onToggleHidden}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export default function NavCustomizePanel({
  isOpen,
  onClose,
  navGroups,
  hiddenItems,
  onToggleHidden,
  onReset,
}: NavCustomizePanelProps) {
  const openerRef = useRef<HTMLElement | null>(null);
  const hiddenCount = hiddenItems.length;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        size="sm"
        showClose={false}
        unstyled
        aria-modal="true"
        className="portal-nav-shell flex flex-col overflow-hidden rounded-lg border shadow-2xl"
        onOpenAutoFocus={() => {
          openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          openerRef.current?.focus();
        }}
      >
        {/* Header */}
        <div className="portal-nav-header flex items-start justify-between gap-3 px-4 py-4 border-b shrink-0">
          <div className="min-w-0">
            <DialogTitle>Customize Navigation</DialogTitle>
            <DialogDescription className="mt-1">Show or hide items in your navigation. Changes are saved automatically.</DialogDescription>
          </div>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Close customize panel">
              <XMarkIcon aria-hidden="true" className="w-5 h-5" />
            </Button>
          </DialogClose>
        </div>

        {/* Item list */}
        <DialogBody className="min-h-0 space-y-4">
          {navGroups.map((group) => (
            <div key={group.id}>
              <h3 className="portal-nav-muted px-2 pb-1 text-sm font-semibold [overflow-wrap:anywhere]">
                {group.label}
              </h3>
              <ul aria-label={group.label}>
                {group.items.map((item) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    depth={0}
                    hiddenItems={hiddenItems}
                    onToggleHidden={onToggleHidden}
                  />
                ))}
              </ul>
            </div>
          ))}
        </DialogBody>

        {/* Footer */}
        <div className="portal-nav-header shrink-0 border-t p-3 space-y-2">
          <p role="status" className="portal-nav-muted text-sm text-center">
            {hiddenCount === 0 ? 'All navigation items are shown.' : `${hiddenCount} item${hiddenCount !== 1 ? 's' : ''} hidden`}
          </p>
          <Button
            type="button"
            variant="secondary"
            onClick={onReset}
            disabled={hiddenCount === 0}
            className="w-full"
          >
            <ArrowUturnLeftIcon aria-hidden="true" className="w-4 h-4" />
            Reset to defaults
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
