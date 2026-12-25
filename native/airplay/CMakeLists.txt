cmake_minimum_required(VERSION 3.16)
project(ManinaAirPlay C CXX)
include(FetchContent)
# UxPlay compiles for the building CPU (-march=native) on x86-64 unless told not to: a receiver built on one Intel
# Mac could then stop with an illegal instruction on an older one. -DNO_MARCH_NATIVE=OFF builds for this CPU.
option(NO_MARCH_NATIVE "Build UxPlay without -march=native" ON)
FetchContent_Declare(ux URL https://codeload.github.com/FDH2/UxPlay/tar.gz/dcbeb072d537521037d9a3f99e9ce00cf0a93b71
    URL_HASH SHA256=fbcdaa2949661a2d96b0d94b84390bc691c2fe64bf9d8579b5a8c3c76ec72e38 DOWNLOAD_EXTRACT_TIMESTAMP TRUE
    SOURCE_SUBDIR manina-no-root-cmake
    PATCH_COMMAND patch -p1 -i ${CMAKE_CURRENT_SOURCE_DIR}/peer.patch)
FetchContent_MakeAvailable(ux)
# Service discovery: Bonjour (dns_sd.h) on a Mac; on Windows UxPlay's own mDNS responder (lib/mdnsd), so no Bonjour
# install is needed.
if(WIN32)
    set(discovery mdnsd)
    # OpenSSL and libplist linked in, as on a Mac (UxPlay's find_library keeps the answer found here first).
    set(OPENSSL_USE_STATIC_LIBS TRUE)
    find_library(LIBPLIST libplist-2.0.a REQUIRED)
    add_compile_definitions(LIBPLIST_STATIC)
else()
    add_compile_definitions(EXTERNAL_DNS_SD UXPLAY_HAVE_APPLE_P2P)
    set(discovery dns_sd)
endif()
foreach(dir ${discovery} llhttp playfair fairplay_v2)
    add_subdirectory(${ux_SOURCE_DIR}/lib/${dir} ${CMAKE_BINARY_DIR}/${dir})
endforeach()
add_subdirectory(${ux_SOURCE_DIR}/lib ${CMAKE_BINARY_DIR}/raop)
add_executable(receiver receiver.c)
target_include_directories(receiver PRIVATE ${ux_SOURCE_DIR}/lib)
target_link_libraries(receiver PRIVATE airplay)
if(WIN32)
    # One self-contained receiver.exe: no MinGW runtime DLLs beside it.
    target_link_libraries(receiver PRIVATE ws2_32 iphlpapi advapi32 -static)
    # No link time in the program: the same source links to the same bytes, so an update that did not change the
    # receiver keeps it running, and the iPhone goes on mirroring (a new server takes over only the same build).
    target_link_options(receiver PRIVATE -Wl,--no-insert-timestamp)
    target_link_libraries(airplay bcrypt) # after the static OpenSSL, which takes its random numbers from it
endif()
if(APPLE)
    # The same on a Mac: no debug map, which names the temporary folder its libraries were built in and the times of
    # their objects (and the program's UUID follows from it).
    target_link_options(receiver PRIVATE -Wl,-S)
endif()
