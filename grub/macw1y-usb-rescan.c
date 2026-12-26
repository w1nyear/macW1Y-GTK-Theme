/*
 * macw1y-usb-rescan.c — UEFI USB/PCI hotplug rescan + GRUB reload helper
 * 1. Calls UEFI ConnectController(Recursive=TRUE) on PCI, USB, BlockIo & all handles
 *    so newly plugged USB 3.0 / Type-C / Thunderbolt drives are enumerated by UEFI.
 * 2. Re-launches grubx64.efi (or BOOTX64.EFI) via LoadImage + StartImage so GRUB's
 *    efidisk driver re-reads the updated UEFI BlockIo handle list from scratch.
 */

#include <efi.h>
#include <efilib.h>

static void connect_protocol_handles(EFI_GUID *guid)
{
    EFI_STATUS status;
    UINTN count = 0;
    EFI_HANDLE *handles = NULL;

    status = uefi_call_wrapper(
        BS->LocateHandleBuffer, 5,
        ByProtocol, guid, NULL, &count, &handles
    );
    if (EFI_ERROR(status) || !handles)
        return;

    for (UINTN i = 0; i < count; i++) {
        uefi_call_wrapper(
            BS->ConnectController, 4,
            handles[i], NULL, NULL, TRUE
        );
    }
    uefi_call_wrapper(BS->FreePool, 1, handles);
}

static void reconnect_protocol_handles(EFI_GUID *guid)
{
    EFI_STATUS status;
    UINTN count = 0;
    EFI_HANDLE *handles = NULL;

    status = uefi_call_wrapper(
        BS->LocateHandleBuffer, 5,
        ByProtocol, guid, NULL, &count, &handles
    );
    if (EFI_ERROR(status) || !handles)
        return;

    for (UINTN i = 0; i < count; i++) {
        uefi_call_wrapper(BS->DisconnectController, 3, handles[i], NULL, NULL);
    }
    uefi_call_wrapper(BS->Stall, 1, 150000);
    for (UINTN i = 0; i < count; i++) {
        uefi_call_wrapper(BS->ConnectController, 4, handles[i], NULL, NULL, TRUE);
    }
    uefi_call_wrapper(BS->FreePool, 1, handles);
}

static void connect_all_handles(void)
{
    EFI_STATUS status;
    UINTN count = 0;
    EFI_HANDLE *handles = NULL;

    status = uefi_call_wrapper(
        BS->LocateHandleBuffer, 5,
        AllHandles, NULL, NULL, &count, &handles
    );
    if (EFI_ERROR(status) || !handles)
        return;

    for (UINTN i = 0; i < count; i++) {
        uefi_call_wrapper(
            BS->ConnectController, 4,
            handles[i], NULL, NULL, TRUE
        );
    }
    uefi_call_wrapper(BS->FreePool, 1, handles);
}

static BOOLEAN file_exists_on_fs(EFI_FILE_HANDLE root, CHAR16 *path)
{
    EFI_FILE_HANDLE fh = NULL;
    EFI_STATUS st = uefi_call_wrapper(
        root->Open, 5,
        root, &fh, path, EFI_FILE_MODE_READ, 0
    );
    if (EFI_ERROR(st) || !fh)
        return FALSE;
    uefi_call_wrapper(fh->Close, 1, fh);
    return TRUE;
}

static EFI_STATUS relaunch_grub(EFI_HANDLE ImageHandle)
{
    static CHAR16 *candidates[] = {
        L"\\EFI\\ubuntu\\grubx64.efi",
        L"\\EFI\\debian\\grubx64.efi",
        L"\\EFI\\fedora\\grubx64.efi",
        L"\\EFI\\arch\\grubx64.efi",
        L"\\EFI\\cachyos\\grubx64.efi",
        L"\\EFI\\manjaro\\grubx64.efi",
        L"\\EFI\\endeavouros\\grubx64.efi",
        L"\\EFI\\BOOT\\grubx64.efi",
        L"\\EFI\\BOOT\\BOOTX64.EFI",
        NULL
    };

    EFI_GUID fs_guid = SIMPLE_FILE_SYSTEM_PROTOCOL;
    UINTN count = 0;
    EFI_HANDLE *handles = NULL;
    EFI_STATUS status = uefi_call_wrapper(
        BS->LocateHandleBuffer, 5,
        ByProtocol, &fs_guid, NULL, &count, &handles
    );
    if (EFI_ERROR(status) || !handles)
        return status;

    for (UINTN i = 0; i < count; i++) {
        EFI_SIMPLE_FILE_SYSTEM_PROTOCOL *fs = NULL;
        if (EFI_ERROR(uefi_call_wrapper(BS->HandleProtocol, 3, handles[i], &fs_guid, (VOID **)&fs)) || !fs)
            continue;

        EFI_FILE_HANDLE root = NULL;
        if (EFI_ERROR(uefi_call_wrapper(fs->OpenVolume, 2, fs, &root)) || !root)
            continue;

        for (UINTN j = 0; candidates[j] != NULL; j++) {
            if (!file_exists_on_fs(root, candidates[j]))
                continue;

            EFI_DEVICE_PATH *dp = FileDevicePath(handles[i], candidates[j]);
            if (!dp)
                continue;

            EFI_HANDLE child = NULL;
            EFI_STATUS lstatus = uefi_call_wrapper(
                BS->LoadImage, 6,
                FALSE, ImageHandle, dp, NULL, 0, &child
            );
            uefi_call_wrapper(BS->FreePool, 1, dp);

            if (!EFI_ERROR(lstatus) && child) {
                uefi_call_wrapper(root->Close, 1, root);
                uefi_call_wrapper(BS->FreePool, 1, handles);
                return uefi_call_wrapper(BS->StartImage, 3, child, NULL, NULL);
            }
        }
        uefi_call_wrapper(root->Close, 1, root);
    }

    uefi_call_wrapper(BS->FreePool, 1, handles);
    return EFI_NOT_FOUND;
}

EFI_STATUS EFIAPI efi_main(EFI_HANDLE ImageHandle, EFI_SYSTEM_TABLE *SystemTable)
{
    InitializeLib(ImageHandle, SystemTable);

    EFI_GUID pci_root_guid = { 0x2F707EBB, 0x4A1A, 0x11d4, { 0x9A, 0x38, 0x00, 0x90, 0x27, 0x3F, 0xC1, 0x4D } };
    EFI_GUID pci_io_guid = EFI_PCI_IO_PROTOCOL_GUID;
    EFI_GUID usb2_hc_guid = { 0x3E745226, 0x9818, 0x45B6, { 0xA2, 0xAC, 0xD7, 0xCD, 0x0E, 0x8B, 0xA2, 0xBC } };
    EFI_GUID usb_io_guid = { 0x2B2F68D6, 0x0CD2, 0x44cf, { 0x8E, 0x8B, 0xBB, 0xA2, 0x0B, 0x1B, 0x5B, 0x75 } };
    EFI_GUID nvme_guid = { 0x52C78312, 0x8EDC, 0x4233, { 0x98, 0xF2, 0x1A, 0x1A, 0xA5, 0xE3, 0x88, 0xA5 } };
    EFI_GUID block_io_guid = EFI_BLOCK_IO_PROTOCOL_GUID;

    /* Pass 0-1: wake/connect PCI root bridges, Thunderbolt 4 & PCI USB controllers */
    connect_protocol_handles(&pci_root_guid);
    connect_protocol_handles(&pci_io_guid);
    uefi_call_wrapper(BS->Stall, 1, 200000);

    /* Pass 2: force xHCI/USB host controllers (including Thunderbolt USB) to re-poll ports */
    reconnect_protocol_handles(&usb2_hc_guid);
    uefi_call_wrapper(BS->Stall, 1, 350000);

    /* Pass 3: bind USB mass-storage, Thunderbolt NVMe, block I/O, and filesystems */
    connect_protocol_handles(&usb_io_guid);
    connect_protocol_handles(&nvme_guid);
    connect_protocol_handles(&block_io_guid);
    connect_all_handles();
    uefi_call_wrapper(BS->Stall, 1, 150000);

    /* Pass 4: start fresh grubx64.efi so efidisk re-enumerates all BlockIo handles */
    relaunch_grub(ImageHandle);

    return EFI_SUCCESS;
}
